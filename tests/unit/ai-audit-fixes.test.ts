import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';

const mockGenerateContent = vi.fn();
vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      generateContent: mockGenerateContent
    };
  }
}));

import {
  db,
  getAiUsageSummary,
  getAppSetting,
  getTenderById,
  initDatabase,
  planFitCall,
  recordAiUsage,
  setAiDailySpendCapUsd,
  setAiProcessingWindowConfig,
  setAppSetting,
  setTextAiToolModels,
  upsertCompany
} from '../../src/server/db/index.js';
import { estimateAiCallCostUsd } from '../../src/server/db/repositories/aiUsageRepo.js';
import {
  claimDueJobs,
  enqueueDocumentJobs,
  getJobsForTender
} from '../../src/server/db/repositories/ingestJobsRepo.js';
import { buildFitPrompt } from '../../src/server/domain/tenderFit.js';
import { processJob } from '../../src/server/runtime/ingestJobProcessor.js';
import type { CrawlerPorts } from '../../src/server/scrapers/crawlerDeps.js';
import type { ScanStateStore } from '../../src/server/scrapers/scanState.js';
import { prepareBidWorkspace } from '../../src/server/services/bidPrepService.js';
import { extractFromDocument } from '../../src/server/services/documentExtractor.js';
import { saveManualDossier } from '../../src/server/services/dossierManager.js';
import { analyzeTenderComplianceGaps } from '../../src/server/services/gapAnalyzer.js';
import { generateWithFallback, resetModelCooldownsForTests } from '../../src/server/services/geminiClient.js';
import { getDailyVisionUsage } from '../../src/server/services/ingestBudget.js';
import { suggestKeywords } from '../../src/server/services/keywordAssistant.js';
import { NetworkMonitor } from '../../src/server/services/networkMonitor.js';
import { parseAiJsonObject, parseAiJsonValue } from '../../src/server/services/ocrResponseParser.js';
import { callPublicAiText, extractTenderFromImage, hasTextAiEngine } from '../../src/server/services/ocrService.js';
import { generateAiCustomOutline } from '../../src/server/services/proposal/proposalPromptContext.js';
import { generateProposalPack, redraftProposalSection } from '../../src/server/services/proposalGenerator.js';
import { extractVaultScanText } from '../../src/server/services/ragService.js';
import {
  FIT_BATCH_SIZE,
  clearTenderFitBackoff,
  resetTenderFitStateForTests,
  runTenderFitCheck
} from '../../src/server/services/tenderFit.js';
import { isOpenAiVisionConfigured } from '../../src/server/services/visionAiClient.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';
import { extractAndRecordAnthropicUsage, extractAndRecordOpenAiUsage } from '../../src/server/services/textAiState.js';
import { makeDocx } from '../fixtures/documents/buildFixtures.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('AI Audit Fixes', () => {
  const clearAll = () => {
    for (const table of [
      'ai_usage_logs',
      'document_ingest_jobs',
      'rfp_forms',
      'proposal_drafts',
      'tender_bid_teams',
      'knowledge_cards',
      'tenders',
      'filtered_tenders',
      'companies'
    ]) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
    db.prepare(
      `DELETE FROM app_settings WHERE key LIKE 'ai_%' OR key LIKE 'ingest_%' OR key IN ('deepseek_api_key','deepseek_model','anthropic_api_key','anthropic_model','gemini_api_key','gemini_model','openai_compat_api_key','openai_compat_base_url','openai_compat_model','text_ai_tool_models','local_ocr_enabled')`
    ).run();
  };

  beforeEach(() => {
    initDatabase();
    clearAll();
    mockGenerateContent.mockReset();
    resetModelCooldownsForTests();
    resetTextAiCooldownForTests();
    resetTenderFitStateForTests();
    setTextAiFetchForTests(null);
    delete process.env.GEMINI_API_KEY;
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    resetModelCooldownsForTests();
    resetTenderFitStateForTests();
    clearAll();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('prices Claude Haiku, Sonnet, Opus and cache_creation tokens accurately and deduplicates usage helpers', () => {
    // Haiku: miss $0.8/M, hit $0.08/M, create $1.0/M, out $4.0/M
    expect(
      estimateAiCallCostUsd({
        model: 'claude-haiku-5-5',
        promptTokens: 2_000_000,
        cacheHitTokens: 1_000_000,
        cacheCreationTokens: 500_000,
        completionTokens: 250_000
      })
    ).toBeCloseTo(0.25 + 0.3125 + 0.05 + 0.625, 6);

    // Opus: miss $15/M, hit $1.5/M, create $18.75/M, out $75/M
    expect(
      estimateAiCallCostUsd({
        model: 'claude-opus-5-5',
        promptTokens: 1_000_000,
        cacheHitTokens: 0,
        cacheCreationTokens: 1_000_000,
        completionTokens: 0
      })
    ).toBeCloseTo(18.75, 6);

    // Sonnet: in $2/M, hit $0.1/M, write $2.5/M, out $10/M
    expect(
      estimateAiCallCostUsd({
        model: 'claude-sonnet-5-5',
        promptTokens: 1_000_000,
        cacheHitTokens: 0,
        cacheCreationTokens: 1_000_000,
        completionTokens: 0
      })
    ).toBeCloseTo(2.5, 6);

    const skipped = extractAndRecordAnthropicUsage(
      'proposal_studio',
      'claude-sonnet-5-5',
      { input_tokens: 100, cache_creation_input_tokens: 500, cache_read_input_tokens: 200, output_tokens: 50 },
      true
    );
    expect(skipped).toEqual({ promptTokens: 800, cacheHitTokens: 200, completionTokens: 50 });
    expect(getAiUsageSummary().today.calls).toBe(0);

    extractAndRecordAnthropicUsage(
      'proposal_studio',
      'claude-haiku-5-5',
      {
        input_tokens: 500_000,
        cache_creation_input_tokens: 500_000,
        cache_read_input_tokens: 1_000_000,
        output_tokens: 0
      },
      false
    );
    expect(getAiUsageSummary().today.calls).toBe(1);
    expect(getAiUsageSummary().today.estimatedCostUsd).toBeCloseTo(0.25 + 0.3125 + 0.05, 6);

    expect(extractAndRecordOpenAiUsage('tender_summary', 'deepseek-flash', undefined, true)).toBeUndefined();
  });

  it('prices Haiku per its 100K input step, Gemini free vs paid tier and DeepSeek off-peak (AI-1)', () => {
    const haiku = (promptTokens: number, cacheHitTokens = 0, cacheCreationTokens = 0, completionTokens = 0) =>
      estimateAiCallCostUsd({
        model: 'claude-haiku-5-5',
        promptTokens,
        cacheHitTokens,
        cacheCreationTokens,
        completionTokens
      });
    // At exactly 100K input the short tier applies: $0.10/M in, $0.50/M out.
    expect(haiku(100_000, 0, 0, 10_000)).toBeCloseTo(0.01 + 0.005, 6);
    // Cache reads count toward the threshold and the long tier prices the whole request.
    expect(haiku(100_001, 90_000, 0, 10_000)).toBeCloseTo((10_001 * 0.5 + 90_000 * 0.05 + 10_000 * 2.5) / 1_000_000, 6);
    // Short-tier cache write and read prices.
    expect(haiku(60_000, 20_000, 40_000, 0)).toBeCloseTo((40_000 * 0.125 + 20_000 * 0.01) / 1_000_000, 6);

    const gemini = {
      model: 'gemini-3.5-flash-lite',
      promptTokens: 1_000_000,
      cacheHitTokens: 0,
      completionTokens: 1_000_000
    };
    expect(estimateAiCallCostUsd(gemini)).toBe(0);
    expect(estimateAiCallCostUsd({ ...gemini, geminiPaidTier: true })).toBeCloseTo(0.3 + 2.5, 6);

    const flash = { model: 'deepseek-flash', promptTokens: 1_000_000, cacheHitTokens: 0, completionTokens: 1_000_000 };
    expect(estimateAiCallCostUsd({ ...flash, isOffPeakUtc: false })).toBeCloseTo(0.3 + 1.2, 6);
    expect(estimateAiCallCostUsd({ ...flash, isOffPeakUtc: true })).toBeCloseTo(0.15 + 0.6, 6);
    const pro = { ...flash, model: 'deepseek-v4-pro', isOffPeakUtc: true };
    expect(estimateAiCallCostUsd(pro)).toBeCloseTo(0.66 + 1.98, 6);
  });

  it('sends Anthropic ephemeral cache_control blocks for system + cachePrefix across callers', async () => {
    setAppSetting('anthropic_api_key', 'sk-ant-cache-test');
    setAppSetting('anthropic_model', 'claude-sonnet-5-5');
    setTextAiToolModels({
      proposal_studio: { provider: 'claude', model: 'claude-sonnet-5-5' },
      gap_analysis: { provider: 'claude', model: 'claude-sonnet-5-5' },
      tender_fit: { provider: 'claude', model: 'claude-haiku-5-5' }
    });

    const bodies: Array<{ system?: unknown; messages?: Array<{ role: string; content: unknown }> }> = [];
    setTextAiFetchForTests(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as {
        system?: unknown;
        messages?: Array<{ role: string; content: unknown }>;
      };
      bodies.push(body);
      const userJson = JSON.stringify(body.messages);
      const reply = userJson.includes('COMPLIANCE GAP AUDIT')
        ? JSON.stringify({ summary: 'OK', overall_readiness: 'ready', gaps: [] })
        : userJson.includes('TAILORED DOCUMENT OUTLINE')
          ? JSON.stringify({
              sections: [
                { heading: '1. Intro', notes: 'A' },
                { heading: '2. Scope', notes: 'B' }
              ]
            })
          : userJson.includes('TENDERS TO SCORE')
            ? JSON.stringify({ results: [{ n: 1, fit: 80, why: 'fits', sector: 'Education', work: 'Consultancy' }] })
            : '## Section Draft\n\nGrounded response text long enough for redraft validation check.';
      return new Response(JSON.stringify({ content: [{ type: 'text', text: reply }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const comp = upsertCompany({ legal_name: 'Cache Test Firm', short_name: 'CTF', ntn: '1234567-8' });
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-cache', 't-cache', 'Curriculum Assessment Study', 'PEF', 'epms_ppra', 'PPRA', 'https://x.pk/c', 'New Opportunity', 'ready')`
    ).run();
    const tender = getTenderById('t-cache')!;

    await analyzeTenderComplianceGaps('t-cache');
    await generateProposalPack({ tenderId: 't-cache', packType: 'pack3_technical' });
    await generateAiCustomOutline({
      tender,
      extractedText: 'RFP details',
      companies: [comp],
      verifiedCards: [],
      title: 'Custom',
      topic: 'Curriculum'
    });
    await redraftProposalSection({ tenderId: 't-cache', sectionHeading: '1. Approach', instructions: 'Expand' });
    await runTenderFitCheck({ force: true });

    expect(bodies).toHaveLength(5);
    for (const body of bodies) {
      expect(body.system).toEqual([{ type: 'text', text: expect.any(String), cache_control: { type: 'ephemeral' } }]);
      const content = body.messages?.[0]?.content as Array<{ type: string; cache_control?: unknown }>;
      expect(Array.isArray(content)).toBe(true);
      expect(content).toHaveLength(2);
      expect(content[0].cache_control).toEqual({ type: 'ephemeral' });
      expect(content[1].cache_control).toBeUndefined();
    }

    const fitPrompt = buildFitPrompt({ profile: 'Edu firm', groups: ['Edu'], pursued: ['A'], passed: ['B'] }, [
      { title: 'Study' }
    ]);
    expect(fitPrompt.cachePrefix).toContain('OUR LINE OF WORK');
    expect(fitPrompt.user).toContain('TENDERS TO SCORE');
  });

  it('enforces daily spend cap and records usageMetadata in generateWithFallback (skipping test probes)', async () => {
    const fakeAi = {
      models: { generateContent: mockGenerateContent }
    } as unknown as GoogleGenAI;

    mockGenerateContent.mockResolvedValueOnce({
      text: '{"ok":true}',
      usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 400, candidatesTokenCount: 200 }
    });
    const probe = await generateWithFallback(fakeAi, { contents: 'ping' }, ['gemini-flash-lite-latest'], undefined, {
      isTestProbe: true
    });
    expect(probe).toBe('{"ok":true}');
    expect(getAiUsageSummary().today.calls).toBe(0);

    mockGenerateContent.mockResolvedValueOnce({
      text: '{"ok":true}',
      usageMetadata: { promptTokenCount: 1500, cachedContentTokenCount: 500, candidatesTokenCount: 300 }
    });
    await generateWithFallback(fakeAi, { contents: 'hello' }, ['gemini-flash-lite-latest'], undefined, {
      toolId: 'tender_summary'
    });
    expect(getAiUsageSummary().today.calls).toBe(1);
    expect(getAiUsageSummary().today.promptTokens).toBe(1500);
    expect(getAiUsageSummary().today.cacheHitTokens).toBe(500);
    expect(getAiUsageSummary().today.completionTokens).toBe(300);

    setAiDailySpendCapUsd(0.01);
    recordAiUsage({
      toolId: 'proposal_studio',
      provider: 'openai',
      model: 'deepseek-v4-pro',
      promptTokens: 50_000,
      completionTokens: 10_000
    });
    const blocked = await generateWithFallback(fakeAi, { contents: 'blocked' }, ['gemini-flash-lite-latest']);
    expect(blocked).toBeNull();
    expect(mockGenerateContent).toHaveBeenCalledTimes(2);

    // Test probe still bypasses spend cap
    mockGenerateContent.mockResolvedValueOnce({ text: 'OK' });
    const probeUnderCap = await generateWithFallback(
      fakeAi,
      { contents: 'ping' },
      ['gemini-flash-lite-latest'],
      undefined,
      { isTestProbe: true }
    );
    expect(probeUnderCap).toBe('OK');
  });

  it('parses fenced JSON objects and arrays with trailing commas via parseAiJsonValue', () => {
    expect(parseAiJsonValue('Here:\n```json\n[{"a":1,},]\n```')).toEqual([{ a: 1 }]);
    expect(parseAiJsonObject('```json\n[1, 2]\n```')).toBeNull();
    expect(parseAiJsonObject('```json\n{"k": "v",}\n```')).toEqual({ k: 'v' });
  });

  it('supports symmetric Gemini <-> Text AI fallback, Vision backups, sequential vault_ocr, and Vision guard', async () => {
    // 1) Provider=gemini with DeepSeek backup even when no Gemini key is saved
    setAppSetting('deepseek_api_key', 'sk-ds-backup');
    setAppSetting('deepseek_model', 'deepseek-flash');
    setTextAiToolModels({
      tender_summary: { provider: 'gemini', fallbackProvider: 'deepseek', fallbackModel: 'deepseek-flash' },
      vision_ocr: { provider: 'gemini', fallbackProvider: 'deepseek', fallbackModel: 'deepseek-flash' }
    });
    expect(hasTextAiEngine('tender_summary')).toBe(true);
    expect(isOpenAiVisionConfigured('vision_ocr')).toBe(true);

    setTextAiFetchForTests(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: '{"title":"Backup OK"}' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
    );

    const textOut = await callPublicAiText({
      toolId: 'tender_summary',
      systemPrompt: 'JSON',
      userPrompt: 'Summarize'
    });
    expect(textOut).toEqual({ text: '{"title":"Backup OK"}', model: 'deepseek-flash' });

    // 2) Vision: Gemini fails -> falls back to DeepSeek backup (with single budget spend)
    setAppSetting('gemini_api_key', 'AIza-vision-fail');
    mockGenerateContent.mockRejectedValue(new Error('503 Service Unavailable'));
    setTextAiFetchForTests(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    referenceNo: 'FB-1',
                    organization: 'PEF',
                    title: 'Fallback Vision Notice',
                    closingDateISO: null,
                    closingDateFormatted: 'Not Available',
                    estimatedValue: null,
                    summaryScope: '• Scope',
                    isCorrigendum: false
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );
    const beforeVision = getDailyVisionUsage().used;
    const visRes = await extractTenderFromImage(PNG, 'image/png');
    expect(visRes?.visionEngine).toBe('openai');
    expect(visRes?.referenceNo).toBe('FB-1');
    expect(getDailyVisionUsage().used).toBe(beforeVision + 1);

    // 3) documentExtractor skips Vision budget when no Vision engine is configured
    setAppSetting('gemini_api_key', null);
    setAppSetting('deepseek_api_key', null);
    setAppSetting('text_ai_tool_models', null);
    const beforeNoEngine = getDailyVisionUsage().used;
    const docNoEngine = await extractFromDocument(PNG, 'image/png', 'scan.png');
    expect(docNoEngine.needsVision).toBe(true);
    expect(getDailyVisionUsage().used).toBe(beforeNoEngine);

    // 4) keywordAssistant prepends saved gemini_model and uses updated Settings label
    mockGenerateContent.mockClear();
    setAppSetting('gemini_api_key', 'AIza-kw-test');
    setAppSetting('gemini_model', 'gemini-2.5-flash');
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({ suggestions: [{ word: 'photovoltaic', reason: 'PV' }] })
    });
    const kwRes = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] });
    expect(kwRes.status).toBe('ok');
    expect(mockGenerateContent.mock.calls[0][0].model).toBe('gemini-2.5-flash');

    setTextAiToolModels({ keyword_assist: { enabled: false } });
    const kwDisabled = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] });
    expect(kwDisabled.message).toContain('Settings & data → AI Tools');

    // 5) ragService extractVaultScanText tries Anthropic sequentially if OpenAI Vision returns empty
    setAppSetting('deepseek_api_key', 'sk-ds-vault');
    setAppSetting('deepseek_model', 'deepseek-flash');
    setAppSetting('anthropic_api_key', 'sk-ant-vault');
    setAppSetting('anthropic_model', 'claude-haiku-5-5');
    setTextAiToolModels({
      vault_ocr: {
        provider: 'deepseek',
        model: 'deepseek-flash',
        fallbackProvider: 'claude',
        fallbackModel: 'claude-haiku-5-5'
      }
    });
    let vaultCalls = 0;
    setTextAiFetchForTests(async url => {
      vaultCalls++;
      if (url.includes('deepseek.com')) {
        return new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ text: 'NTN 1234567-8' }) }] }),
        { status: 200 }
      );
    });
    const vaultText = await extractVaultScanText(PNG, 'image/png');
    expect(vaultCalls).toBe(2);
    expect(vaultText).toBe('NTN 1234567-8');
  });

  it('enforces Option A processing windows, offline gating, batch size 25, and backoff clearing in tenderFit', async () => {
    expect(FIT_BATCH_SIZE).toBe(25);
    const engine = {
      state: 'ok' as const,
      connection: 'deepseek' as const,
      model: 'deepseek-flash',
      mainReady: true,
      backup: null
    };
    expect(planFitCall(engine, false, { mode: 'always', windows: [] })).toEqual({
      allowed: true,
      useMain: true,
      useBackup: false
    });
    const monPeakMs = Date.parse('2026-12-07T07:00:00Z'); // 12:00 PKT Mon
    const customCfg = {
      mode: 'custom' as const,
      windows: [{ id: 'w1', label: 'Evening', days: [1], startPkt: '18:00', endPkt: '22:00' }]
    };
    expect(planFitCall(engine, true, customCfg, monPeakMs).allowed).toBe(false);
    expect(planFitCall(engine, false, customCfg, Date.parse('2026-12-07T14:00:00Z')).allowed).toBe(true); // 19:00 PKT Mon

    setAppSetting('anthropic_api_key', 'sk-ant-fit');
    setTextAiToolModels({ tender_fit: { provider: 'claude', model: 'claude-haiku-5-5' } });
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-fit-net', 't-fit-net', 'School Repair', 'PEF', 'sppra', 'SPPRA', 'https://x.pk/f', 'New Opportunity', 'ready')`
    ).run();

    const offlineMonitor = new NetworkMonitor({
      probeEndpoint: async () => ({ ok: false, latencyMs: null, error: 'ENOTFOUND' })
    });
    const offlineReport = await runTenderFitCheck({ networkMonitor: offlineMonitor });
    expect(offlineReport.skipped).toBe('offline');

    // Error sets backoff; clearTenderFitBackoff clears it
    setTextAiFetchForTests(async () => new Response('bad json', { status: 200 }));
    const onlineMonitor = new NetworkMonitor({
      probeEndpoint: async () => ({ ok: true, latencyMs: 10 })
    });
    const errReport = await runTenderFitCheck({ networkMonitor: onlineMonitor });
    expect(errReport.error).toBeTruthy();
    expect((await runTenderFitCheck({ networkMonitor: onlineMonitor })).skipped).toBe('backing_off');
    clearTenderFitBackoff();
    setTextAiFetchForTests(
      async () =>
        new Response(
          JSON.stringify({
            content: [
              { type: 'text', text: '{"results":[{"n":1,"fit":85,"why":"good","sector":"Education","work":"Repair"}]}' }
            ]
          }),
          { status: 200 }
        )
    );
    const okReport = await runTenderFitCheck({ networkMonitor: onlineMonitor });
    expect(okReport.checked).toBe(1);
  });

  it('defers Auto-Brief during closed processing windows and runs it once the window opens', async () => {
    setAppSetting('deepseek_api_key', 'sk-ab-defer');
    setAppSetting('deepseek_model', 'deepseek-flash');
    setTextAiToolModels({ auto_brief: { provider: 'deepseek', model: 'deepseek-flash' } });
    // Peak UTC time (12:00 PKT Mon) with deepseek_offpeak -> closed
    vi.useFakeTimers({ now: Date.parse('2026-12-07T07:00:00Z'), toFake: ['Date'] });
    setAiProcessingWindowConfig({ mode: 'deepseek_offpeak', windows: [] });

    const docxBuf = await makeDocx([
      'PUNJAB EDUCATION FOUNDATION',
      'Invitation for Bids - School Solarization Project (Ref: RFP-DEF-2026)',
      'Scope of Work: Supply and installation of solar systems across 20 schools in Punjab.',
      'Last date for submission of bids: 10-02-2027 at 02:00 PM.'
    ]);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-ab-defer', 't-ab-defer', 'epms_ppra', 'PPRA', 'School Solar', 'PEF', 'https://x.pk/abd', 'New Opportunity', 'ready')`
    ).run();
    const cached = saveManualDossier(
      't-ab-defer',
      'rfp.docx',
      docxBuf,
      'RFP.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    cached.originalUrl = 'https://example.com/rfp-defer.docx';
    db.prepare('UPDATE tenders SET cached_dossiers = ? WHERE id = ?').run(JSON.stringify([cached]), 't-ab-defer');
    enqueueDocumentJobs('t-ab-defer', [{ url: 'https://example.com/rfp-defer.docx', label: 'RFP.docx' }]);

    const fakeScanState = {
      isScanning: () => false,
      getDocQueue: () => null,
      updateDocQueueStatus: vi.fn()
    } as unknown as ScanStateStore;
    const noopPorts = {
      fetchHtml: vi.fn(),
      postForm: vi.fn(),
      sleep: vi.fn(async () => {}),
      fetchFileBuffer: vi.fn(),
      downloadAndCacheDossier: vi.fn()
    } as unknown as CrawlerPorts;
    const onlineMonitor = new NetworkMonitor({ probeEndpoint: async () => ({ ok: true, latencyMs: 10 }) });

    const firstJob = claimDueJobs(5)[0];
    const res1 = await processJob(firstJob, {
      activeScanState: fakeScanState,
      activeNetworkMonitor: onlineMonitor,
      activeCrawlerPorts: noopPorts
    });
    expect(res1.outcome).toBe('deferred');
    expect(getJobsForTender('t-ab-defer')[0].last_error).toContain('Auto-Brief');
    expect(getTenderById('t-ab-defer')?.bid_brief ?? null).toBeNull();

    // Advance past 30m deferral (SQLite clock) and open AI window (JS clock)
    db.prepare(
      "UPDATE document_ingest_jobs SET next_retry_at = datetime('now', '-1 minute') WHERE tender_id = 't-ab-defer'"
    ).run();
    vi.setSystemTime(Date.parse('2026-12-07T10:30:00Z')); // 15:30 PKT (off-peak!)
    setTextAiFetchForTests(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    referenceNo: 'RFP-DEF-2026',
                    organization: 'PEF',
                    title: 'School Solar',
                    closingDateISO: '2027-02-10T14:00:00+05:00',
                    closingDateFormatted: '10 Feb 2027',
                    estimatedValue: null,
                    summaryScope: '• Solarize 20 schools',
                    isCorrigendum: false,
                    bidBrief: {
                      bidSecurityAmount: '2% CDR',
                      tenderFee: null,
                      requiredRegistrations: ['PEC C5'],
                      requiredExperience: null,
                      deliverablesSummary: ['Solar PV'],
                      bidMethod: 'Single Stage - Two Envelope'
                    }
                  })
                }
              }
            ]
          }),
          { status: 200 }
        )
    );

    const secondJob = claimDueJobs(5)[0];
    expect(secondJob).toBeDefined();
    const res2 = await processJob(secondJob, {
      activeScanState: fakeScanState,
      activeNetworkMonitor: onlineMonitor,
      activeCrawlerPorts: noopPorts
    });
    expect(res2.outcome).toBe('completed');
    expect(getTenderById('t-ab-defer')?.bid_brief?.bidMethod).toBe('Single Stage - Two Envelope');
  });

  it('deduplicates concurrent prepareBidWorkspace calls and clears legacy keyword_assist false flag', async () => {
    setAppSetting('ai_keyword_assist_enabled', 'false');
    setTextAiToolModels({ keyword_assist: { provider: 'claude' } });
    expect(getAppSetting('ai_keyword_assist_enabled')).toBeNull();

    setAppSetting('ai_keyword_assist_enabled', 'false');
    setTextAiToolModels({ keyword_assist: { enabled: true } });
    expect(getAppSetting('ai_keyword_assist_enabled')).toBeNull();

    setAppSetting('deepseek_api_key', 'sk-lock-test');
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES ('t-lock', 't-lock', 'Lock Test Tender', 'PEF', 'sppra', 'PPRA', 'https://x.pk/l', 'Preparing Bid')`
    ).run();

    let aiCalls = 0;
    setTextAiFetchForTests(async () => {
      aiCalls++;
      await new Promise(resolve => setTimeout(resolve, 40));
      return new Response(
        JSON.stringify({
          choices: [
            { message: { content: JSON.stringify({ summary: 'Ready', overall_readiness: 'ready', gaps: [] }) } }
          ]
        }),
        { status: 200 }
      );
    });

    const [a, b] = await Promise.all([prepareBidWorkspace('t-lock'), prepareBidWorkspace('t-lock')]);
    expect(a).toBe(b);
    expect(aiCalls).toBe(2); // gap_analysis + pack1_gonogo ran once, not twice
  });
});
