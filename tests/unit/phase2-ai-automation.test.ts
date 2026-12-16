import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pktClosing, pktDateText } from '../setup/dates.js';
import { createApp } from '../../server.js';
import {
  db,
  getTenderById,
  initDatabase,
  isAiToolEnabled,
  listKnowledgeCards,
  setAiProcessingWindowConfig,
  setAppSetting,
  setTextAiToolModels,
  upsertCompany
} from '../../src/server/db/index.js';
import { claimDueJobs, enqueueDocumentJobs } from '../../src/server/db/repositories/ingestJobsRepo.js';
import { saveDomainTrack } from '../../src/server/db/repositories/tracksRepo.js';
import { recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import { saveManualDossier } from '../../src/server/services/dossierManager.js';
import { processJob } from '../../src/server/runtime/ingestJobProcessor.js';
import { buildSmartTenderDigest } from '../../src/server/services/documentFieldExtractor.js';
import { extractFromDocument } from '../../src/server/services/documentExtractor.js';
import { analyzeTenderComplianceGaps } from '../../src/server/services/gapAnalyzer.js';
import { suggestKeywords } from '../../src/server/services/keywordAssistant.js';
import {
  extractTenderFromImage,
  extractTenderListFromHtmlWithAI,
  summarizeTenderTextWithAI
} from '../../src/server/services/ocrService.js';
import { resetModelCooldownsForTests } from '../../src/server/services/geminiClient.js';
import { generateProposalPack } from '../../src/server/services/proposalGenerator.js';
import { extractVaultScanText, ingestKnowledgeDocument } from '../../src/server/services/ragService.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';
import { extractCardsFromVaultDocument } from '../../src/server/services/vaultCardExtractor.js';
import { runTenderFitCheck } from '../../src/server/services/tenderFit.js';
import { defaultNetworkMonitor } from '../../src/server/services/networkMonitor.js';
import type { CrawlerPorts } from '../../src/server/scrapers/crawlerDeps.js';
import type { ScanStateStore } from '../../src/server/scrapers/scanState.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('Phase 2 AI automation: per-feature toggles, Auto-Brief, Vault Auto-OCR & smart digest', () => {
  const app = createApp();

  const cleanup = () => {
    db.prepare('DELETE FROM tenders').run();
    db.prepare('DELETE FROM filtered_tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    db.prepare('DELETE FROM companies').run();
    db.prepare(
      `DELETE FROM app_settings WHERE key LIKE 'ai_keyword%' OR key LIKE 'ingest_ai_text_calls%' OR key IN ('deepseek_api_key', 'deepseek_model', 'anthropic_api_key', 'text_ai_tool_models', 'gemini_api_key', 'local_ocr_enabled', 'ingest_vision_calls_per_day', 'ai_processing_window_mode', 'ai_processing_windows', 'ai_offpeak_batch_only')`
    ).run();
  };

  beforeEach(() => {
    initDatabase();
    cleanup();
    setAiProcessingWindowConfig({ mode: 'always', windows: [] });
    resetTextAiCooldownForTests();
    resetModelCooldownsForTests();
    setTextAiFetchForTests(null);
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    resetModelCooldownsForTests();
    cleanup();
    vi.restoreAllMocks();
  });

  it('persists enabled: false per feature via API and blocks AI calls across all 10 tools', async () => {
    const fetchMock = vi.fn(async () => new Response('should not run', { status: 200 }));
    setTextAiFetchForTests(fetchMock);

    const keyRes = await request(app)
      .post('/api/ai/connection')
      .send({ provider: 'deepseek', apiKey: 'sk-phase2-toggle-test', model: 'deepseek-flash' });
    expect(keyRes.status).toBe(200);

    const saveRes = await request(app)
      .post('/api/ai/tool-models')
      .send({
        toolModels: {
          proposal_studio: { enabled: false },
          gap_analysis: { enabled: false },
          vault_extract: { enabled: false },
          vault_ocr: { enabled: false },
          auto_brief: { enabled: false },
          tender_summary: { enabled: false },
          keyword_assist: { enabled: false },
          tender_fit: { enabled: false },
          scraper_heal: { enabled: false },
          vision_ocr: { enabled: false }
        }
      });

    expect(saveRes.status).toBe(200);
    expect(saveRes.body.toolModels.auto_brief).toEqual({ enabled: false });
    expect(isAiToolEnabled('auto_brief')).toBe(false);
    expect(isAiToolEnabled('vault_ocr')).toBe(false);

    const storageRes = await request(app).get('/api/storage');
    expect(storageRes.status).toBe(200);
    expect(storageRes.body.ai_tool_models.proposal_studio).toEqual({ enabled: false });

    const comp = upsertCompany({ legal_name: 'Acme Engineering', short_name: 'Acme', ntn: '1234567-1' });
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-toggle-1', 't-toggle-1', 'epms_ppra', 'Federal PPRA', 'Solar Works', 'NHA', 'https://example.com/1', 'Preparing Bid', 'ready')`
    ).run();
    const item = await ingestKnowledgeDocument({
      companyId: comp.id,
      title: 'Company Profile',
      docKind: 'company_profile',
      filename: 'profile.txt',
      buffer: Buffer.from('Acme Engineering completed 3 solar grid projects worth PKR 50M in 2025.')
    });

    await generateProposalPack({ tenderId: 't-toggle-1', packType: 'pack3_technical' });
    await analyzeTenderComplianceGaps('t-toggle-1');
    await extractCardsFromVaultDocument(item.id);
    expect(await extractVaultScanText(PNG, 'image/png')).toBe('');
    expect(
      await summarizeTenderTextWithAI({ title: 'T', organization: 'Org', rawText: 'Bid notice', toolId: 'auto_brief' })
    ).toBeNull();
    expect(
      await summarizeTenderTextWithAI({
        title: 'T',
        organization: 'Org',
        rawText: 'Bid notice',
        toolId: 'tender_summary'
      })
    ).toBeNull();
    expect((await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] })).status).toBe(
      'disabled'
    );
    saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] }, { rescore: false });
    recordFilteredTender({ id: 'fit-off-1', title: 'Solar lights', portal_id: 'epms_ppra', reason: 'no_keyword' });
    expect((await runTenderFitCheck({ force: true })).skipped).toBe('off');
    expect(
      await extractTenderListFromHtmlWithAI({
        compactedHtml: '<html><body>Active tenders list with procurement notices</body></html>',
        portalName: 'Test',
        baseUrl: 'https://example.com',
        tendersUrl: 'https://example.com/tenders'
      })
    ).toEqual([]);
    expect(await extractTenderFromImage(PNG, 'image/png')).toBeNull();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('auto-briefs digital Inbox documents using the auto_brief model while preserving high-confidence local deadlines', async () => {
    setAppSetting('deepseek_api_key', 'sk-autobrief-test');
    setAppSetting('deepseek_model', 'deepseek-flash');
    setTextAiToolModels({
      auto_brief: { model: 'deepseek-v4-pro', provider: 'deepseek' }
    });

    // The document says 55 days out; the AI says 65. The local, high-confidence date must win.
    const aiClosing = pktClosing(65, 11);
    const localDeadline = pktDateText(55);
    const seenModels: string[] = [];
    setTextAiFetchForTests(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { model: string };
      seenModels.push(body.model);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  referenceNo: 'RFP-AB-2026',
                  organization: 'PEF',
                  title: 'School Solarization',
                  closingDateISO: aiClosing.pkt,
                  closingDateFormatted: aiClosing.formatted,
                  estimatedValue: 'PKR 25,000,000',
                  summaryScope: '• Supply and install solar systems across 40 schools\n• PEC C5 and NTN mandatory',
                  isCorrigendum: false,
                  bidBrief: {
                    bidSecurityAmount: '2% CDR',
                    tenderFee: 'PKR 5,000',
                    requiredRegistrations: ['PEC C5', 'NTN'],
                    requiredExperience: '3 similar projects',
                    deliverablesSummary: ['Site survey', 'Installation'],
                    bidMethod: 'Single Stage - Two Envelope'
                  }
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const { makeDocx } = await import('../fixtures/documents/buildFixtures.js');
    const docxBuf = await makeDocx([
      'PUNJAB EDUCATION FOUNDATION',
      'Invitation for Bids - School Solarization Project (Ref: RFP-AB-2026)',
      'Scope of Work: Supply, installation and commissioning of 10kW hybrid solar systems across 40 district schools.',
      'Eligibility: Bidders must hold valid PEC C5 registration and NTN.',
      `Last date for submission of bids: ${localDeadline.dmy} at 02:00 PM.`
    ]);

    const docxExtracted = await extractFromDocument(
      docxBuf,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'RFP.docx',
      {
        title: 'School Solarization',
        organization: 'PEF',
        allowAiCrossCheck: false,
        autoBriefIfMissing: true,
        summaryToolId: 'auto_brief'
      }
    );

    expect(seenModels).toEqual(['deepseek-v4-pro']);
    expect(docxExtracted.confidence).toBe('high');
    // The local high-confidence deadline is preserved rather than overwritten by the AI's later date
    expect(docxExtracted.closingDateISO).toContain(localDeadline.iso);
    expect(docxExtracted.bidBrief?.bidMethod).toBe('Single Stage - Two Envelope');
    expect(docxExtracted.summaryScope).toContain('40 schools');

    // End-to-end background ingestJobProcessor test: extracts text without making a duplicate bid_brief AI call
    // (the single consolidated SUM-1 Structured Summary is built afterward by runTenderSummaries).
    seenModels.length = 0;
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-ab-1', 't-ab-1', 'epms_ppra', 'Federal PPRA', 'School Solarization', 'PEF', 'https://example.com/ab1', 'New Opportunity', 'ready')`
    ).run();
    const cachedReady = saveManualDossier(
      't-ab-1',
      'rfp.docx',
      docxBuf,
      'RFP.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    cachedReady.originalUrl = 'https://example.com/rfp.docx';
    db.prepare('UPDATE tenders SET cached_dossiers = ? WHERE id = ?').run(JSON.stringify([cachedReady]), 't-ab-1');
    enqueueDocumentJobs('t-ab-1', [{ url: 'https://example.com/rfp.docx', label: 'RFP.docx' }]);

    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-ab-await', 't-ab-await', 'epms_ppra', 'Federal PPRA', 'Unknown Listing', 'PEF', 'https://example.com/ab2', 'New Opportunity', 'awaiting_scope')`
    ).run();
    const cachedAwait = saveManualDossier(
      't-ab-await',
      'await.docx',
      docxBuf,
      'await.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    cachedAwait.originalUrl = 'https://example.com/await.docx';
    db.prepare('UPDATE tenders SET cached_dossiers = ? WHERE id = ?').run(JSON.stringify([cachedAwait]), 't-ab-await');
    enqueueDocumentJobs('t-ab-await', [{ url: 'https://example.com/await.docx', label: 'await.docx' }]);

    const claimed = claimDueJobs(10);
    const jobReady = claimed.find(j => j.tender_id === 't-ab-1')!;
    const jobAwait = claimed.find(j => j.tender_id === 't-ab-await')!;
    expect(jobReady).toBeDefined();
    expect(jobAwait).toBeDefined();

    const noopPorts: CrawlerPorts = {
      fetchHtml: vi.fn(),
      postForm: vi.fn(),
      sleep: vi.fn(async () => {}),
      fetchFileBuffer: vi.fn(),
      downloadAndCacheDossier: vi.fn()
    };
    const fakeScanState = {
      isScanning: () => false,
      getDocQueue: () => null,
      updateDocQueueStatus: vi.fn()
    } as unknown as ScanStateStore;

    await processJob(jobReady, {
      activeScanState: fakeScanState,
      activeNetworkMonitor: defaultNetworkMonitor,
      activeCrawlerPorts: noopPorts
    });
    await processJob(jobAwait, {
      activeScanState: fakeScanState,
      activeNetworkMonitor: defaultNetworkMonitor,
      activeCrawlerPorts: noopPorts
    });

    expect(seenModels).toEqual([]);
    const extractedRow = db.prepare('SELECT extracted_text FROM tenders WHERE id = ?').get('t-ab-1') as
      { extracted_text: string } | undefined;
    expect(extractedRow?.extracted_text).toContain('40 district schools');
    expect(getTenderById('t-ab-1')?.bid_brief ?? null).toBeNull();
    expect(getTenderById('t-ab-await')?.bid_brief ?? null).toBeNull();
  });

  it('auto-OCRs scanned Firm Vault images via vault_ocr and extracts up to 12 cards across 48k chars', async () => {
    setAppSetting('anthropic_api_key', 'sk-ant-vault-ocr-test');
    setTextAiToolModels({
      vault_ocr: { model: 'claude-haiku-5-5', provider: 'claude' },
      vault_extract: { model: 'claude-sonnet-5-5', provider: 'claude' }
    });

    const comp = upsertCompany({ legal_name: 'Beacon Consultants', short_name: 'Beacon' });
    const modelsCalled: string[] = [];

    setTextAiFetchForTests(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { model: string; messages: Array<{ content: unknown }> };
      modelsCalled.push(body.model);
      const isImageMsg = Array.isArray(body.messages?.[0]?.content);
      if (isImageMsg) {
        return new Response(
          JSON.stringify({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  text: 'PEC License C4/2026-8891 issued to Beacon Consultants valid until 2027-06-30. NTN 9988776-5.'
                })
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const cards = Array.from({ length: 10 }, (_, idx) => ({
        card_type: 'project_credential',
        title: `Completed Solar Project #${idx + 1}`,
        valid_until: null,
        fields: { summary: `Delivered project #${idx + 1}` }
      }));
      return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ cards }) }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const uploaded = await ingestKnowledgeDocument({
      companyId: comp.id,
      title: 'PEC Scan',
      docKind: 'statutory_certificate',
      filename: 'pec-scan.png',
      buffer: PNG,
      mimeType: 'image/png'
    });

    expect(modelsCalled).toEqual(['claude-haiku-5-5']);
    expect(uploaded.extracted_text).toContain('PEC License C4/2026-8891');
    expect(uploaded.chunk_count).toBe(1);

    // Long text (>12,000 chars) + up to 12 cards extraction
    const longItem = await ingestKnowledgeDocument({
      companyId: comp.id,
      title: 'Full Capability Profile',
      docKind: 'company_profile',
      filename: 'capability.txt',
      buffer: Buffer.from(`${'Past project summary block. '.repeat(900)}\nProject #10 at tail.`)
    });
    const extracted = await extractCardsFromVaultDocument(longItem.id);
    expect(modelsCalled).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    expect(extracted?.method).toBe('ai');
    expect(extracted?.cards).toHaveLength(10);
    expect(listKnowledgeCards({ companyId: comp.id })).toHaveLength(10);
  });

  it('builds smart 40k-char tender digests preserving head, middle scope, and tail', () => {
    const head = `COVER SHEET BID SECURITY PKR 500,000 ${'A'.repeat(14_500)}`;
    const middle = `\nScope of Work: Supply and commissioning of 200kW grid-tied solar PV plants with net metering.\n${'B'.repeat(20_000)}`;
    const tail = `\nANNEXURE-Z SUBMISSION CHECKLIST ${'C'.repeat(7_500)}`;
    const full = `${head}${middle}${tail}`;

    const digest = buildSmartTenderDigest(full, 40_000);
    expect(digest.length).toBeLessThanOrEqual(40_000);
    expect(digest).toContain('COVER SHEET BID SECURITY PKR 500,000');
    expect(digest).toContain('Scope of Work: Supply and commissioning of 200kW');
    expect(digest).toContain('ANNEXURE-Z SUBMISSION CHECKLIST');
  });
});
