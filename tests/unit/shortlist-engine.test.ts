import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  db,
  initDatabase,
  createManualTender,
  getTenderById,
  saveDomainTrack,
  setAppSetting,
  updateTenderStatus,
  toggleTenderBookmark
} from '../../src/server/db/index.js';
import {
  computeFastSemanticEmbedding,
  EMBEDDING_DIM,
  serializeEmbedding
} from '../../src/server/domain/embeddingService.js';
import { scoreWithPersonalHistory } from '../../src/server/domain/personalShortlister.js';
import {
  __setRerankerPipelineForTests,
  getRerankerStatus,
  scoreCrossEncoderPairs
} from '../../src/server/domain/rerankerService.js';
import {
  getShortlistStatus,
  refreshLocalShortlist,
  runInboxShortlist
} from '../../src/server/services/shortlistService.js';
import { resetTextAiCooldownForTests } from '../../src/server/services/textAiClient.js';

describe('Smart Shortlisting Engine (Personal History, Reranker & Groq Batch AI)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM corrigendum_logs').run();
    db.prepare('DELETE FROM pipeline_audit_logs').run();
    db.prepare('DELETE FROM tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'groq_%' OR key LIKE 'ingest_ai_text_calls_%'").run();
    __setRerankerPipelineForTests(null);
    resetTextAiCooldownForTests();
  });

  afterEach(() => {
    __setRerankerPipelineForTests(null);
    resetTextAiCooldownForTests();
  });

  it('scores personal fit higher for solar/TVET tenders matching Won/Tracked history vs Passed', () => {
    const w1 = createManualTender({
      title: 'Turnkey Solar PV Rooftop System 200kW for DHQ Hospital',
      organization: 'Energy Department',
      description: 'Supply and installation of solar photovoltaic panels and net metering'
    });
    updateTenderStatus(w1.id, 'Won');

    const w2 = createManualTender({
      title: 'Solarization of Vocational Training Institutes in Punjab',
      organization: 'PSDF',
      description: 'Hybrid solar inverter and battery bank'
    });
    updateTenderStatus(w2.id, 'Under Review');

    const p1 = createManualTender({
      title: 'Supply of Hospital Surgical Gloves and Syringes',
      organization: 'Health Dept',
      description: 'Medical consumables procurement'
    });
    updateTenderStatus(p1.id, 'Passed');

    const p2 = createManualTender({
      title: 'Procurement of Cardiac Ward Medical Reagents',
      organization: 'PIMS',
      description: 'Laboratory diagnostic consumables'
    });
    updateTenderStatus(p2.id, 'Passed');

    const solarCandidate = createManualTender({
      title: 'Installation of 150kW Photovoltaic Array at TEVTA Campus',
      organization: 'KP-TEVTA',
      description: 'Solar panels and grid-tied inverter'
    });
    const medCandidate = createManualTender({
      title: 'Supply of Disposable Syringes and Surgical Consumables',
      organization: 'Health Directorate',
      description: 'Hospital medical supplies'
    });

    const rows = db
      .prepare('SELECT id, title, organization, description, pipeline_status, is_bookmarked, embedding FROM tenders')
      .all() as Array<{
      id: string;
      title: string;
      organization: string | null;
      description: string | null;
      pipeline_status: string;
      is_bookmarked: number;
      embedding: Buffer | null;
    }>;

    const solarVerdict = scoreWithPersonalHistory(
      solarCandidate as unknown as Parameters<typeof scoreWithPersonalHistory>[0],
      rows
    );
    const medVerdict = scoreWithPersonalHistory(
      medCandidate as unknown as Parameters<typeof scoreWithPersonalHistory>[0],
      rows
    );

    expect(solarVerdict).not.toBeNull();
    expect(medVerdict).not.toBeNull();
    expect(solarVerdict!.score).toBeGreaterThan(medVerdict!.score);
    expect(solarVerdict!.reason).toContain('Matches tracked history');
  });

  it('requires at least 2 positive training samples and isolates mismatched model spaces (DED-6)', () => {
    const t1 = createManualTender({ title: 'Solar Panels Supply', organization: 'FDE' });
    toggleTenderBookmark(t1.id);
    const cand = createManualTender({ title: 'Solar Inverter System', organization: 'PSEB' });

    const singlePositive = [
      {
        id: t1.id,
        title: t1.title,
        organization: t1.organization,
        description: t1.description,
        pipeline_status: 'New Opportunity',
        is_bookmarked: 1,
        embedding: null
      }
    ];
    expect(
      scoreWithPersonalHistory(
        {
          id: cand.id,
          title: cand.title,
          organization: cand.organization,
          description: cand.description,
          embedding: null
        },
        singlePositive
      )
    ).toBeNull();

    // Even when candidate has a 'bge' vector and positives only have 'minilm', falls back safely to 'fast'
    const vec = new Float32Array(EMBEDDING_DIM).fill(0.05);
    const twoPositives = [
      { ...singlePositive[0], embedding: serializeEmbedding(vec, 'minilm') },
      {
        id: 'pos-2',
        title: 'Photovoltaic Grid System',
        organization: 'AEDB',
        description: 'Solar arrays',
        pipeline_status: 'Won',
        is_bookmarked: 0,
        embedding: serializeEmbedding(vec, 'minilm')
      }
    ];
    const res = scoreWithPersonalHistory(
      {
        id: cand.id,
        title: cand.title,
        organization: cand.organization,
        description: cand.description,
        embedding: serializeEmbedding(computeFastSemanticEmbedding('unrelated medical'), 'bge')
      },
      twoPositives
    );
    expect(res).not.toBeNull();
    expect(res!.score).toBeGreaterThan(20);
  });

  it('supports local cross-encoder reranker scoring and graceful unavailable fallback', async () => {
    expect(await scoreCrossEncoderPairs('solar energy', ['Solar PV'])).toBeNull();

    __setRerankerPipelineForTests(async (_query, docs) => docs.map(d => (d.toLowerCase().includes('solar') ? 92 : 18)));
    expect(getRerankerStatus().loaded).toBe(true);

    const scores = await scoreCrossEncoderPairs('Solar & Clean Energy', [
      '100kW Solar PV installation',
      'Janitorial cleaning services'
    ]);
    expect(scores).toEqual([92, 18]);
  });

  it('blends personal history, reranker, and mocked Groq batch AI and persists shortlist columns', async () => {
    saveDomainTrack({ name: 'Solar Energy', positive_keywords: ['solar', 'photovoltaic'], negative_keywords: [] });
    setAppSetting('groq_api_key', 'gsk_test_free_key_123456');

    const past1 = createManualTender({ title: '100kW Solar PV for Hospital', organization: 'Health Dept' });
    updateTenderStatus(past1.id, 'Won');
    const past2 = createManualTender({ title: '50kW Rooftop Solar School', organization: 'FDE' });
    updateTenderStatus(past2.id, 'Under Review');

    const inboxTarget = createManualTender({
      title: 'Turnkey Solarization of District Courts',
      organization: 'Punjab Judicial Academy',
      description: 'Design, supply and commissioning of solar PV system.'
    });

    __setRerankerPipelineForTests(async (_q, docs) => docs.map(() => 84));

    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  items: [
                    { id: inboxTarget.id, score: 91, reason: 'Direct solar PV turnkey match' },
                    { id: 'non-existent-id', score: 99, reason: 'Should be ignored' }
                  ]
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const report = await runInboxShortlist({ mode: 'auto', fetchFn: mockFetch });
    expect(report.scored).toBe(1);
    expect(report.usedPersonal).toBe(true);
    expect(report.usedReranker).toBe(true);
    expect(report.usedAi).toBe(true);
    expect(report.aiProvider).toContain('groq:');

    const updated = getTenderById(inboxTarget.id)!;
    expect(updated.shortlist_score).toBeGreaterThanOrEqual(65);
    expect(updated.shortlist_source).toBe('hybrid');
    expect(updated.shortlist_reason).toContain('Direct solar PV turnkey match');

    const status = getShortlistStatus();
    expect(status.personalTraining.ready).toBe(true);
    expect(status.inboxScoredCount).toBe(1);
    expect(status.aiProvider.groqConfigured).toBe(true);
    expect(status.aiProvider.groqMaskedKey).not.toContain('123456_invalid');

    // refreshLocalShortlist skips already-scored tenders (onlyUnscored: true)
    const localFollowup = await refreshLocalShortlist(20);
    expect(localFollowup.scored).toBe(0);
  });

  it('handles malformed AI JSON safely without crashing and preserves local signals', async () => {
    setAppSetting('groq_api_key', 'gsk_test_free_key_999999');
    const target = createManualTender({ title: 'TVET Curriculum Development', organization: 'NAVTTC' });
    __setRerankerPipelineForTests(async (_q, docs) => docs.map(() => 77));

    const badJsonFetch = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: 'not valid json {' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    const report = await runInboxShortlist({ mode: 'auto', fetchFn: badJsonFetch });
    expect(report.scored).toBe(1);
    expect(report.usedReranker).toBe(true);
    expect(report.usedAi).toBe(false);
    expect(getTenderById(target.id)!.shortlist_score).toBe(77);
    expect(getTenderById(target.id)!.shortlist_source).toBe('reranker');
  });
});
