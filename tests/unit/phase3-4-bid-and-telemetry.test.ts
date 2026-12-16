import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.js';
import {
  closeDatabase,
  db,
  getAiUsageSummary,
  getSchemaVersion,
  getTenderBidTeam,
  getTenderById,
  getTodayAiSpendUsd,
  initDatabase,
  isWithinDeepSeekOffPeakUtc,
  listProposalDrafts,
  listRfpForms,
  recordAiUsage,
  setAiDailySpendCapUsd,
  setAiOffPeakBatchOnly,
  setAppSetting,
  setAutoPrepareOnTrackEnabled,
  upsertCompany,
  upsertKnowledgeCard
} from '../../src/server/db/index.js';
import { analyzeTenderComplianceGaps } from '../../src/server/services/gapAnalyzer.js';
import { tryConsumeDailyAiText } from '../../src/server/services/ingestBudget.js';
import { buildSharedBidContextPrefix } from '../../src/server/services/proposal/proposalPromptContext.js';
import {
  createCustomOutlineDraftWithAi,
  generateProposalPack,
  redraftProposalSection
} from '../../src/server/services/proposalGenerator.js';
import { detectRfpPrescribedFormsWithAi } from '../../src/server/services/rfpFormsDetector.js';
import { callOpenAiVisionExtraction } from '../../src/server/services/visionAiClient.js';
import { callTextAiCompletionDetailed } from '../../src/server/services/textAiClient.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';
import { runTenderFitCheck } from '../../src/server/services/tenderFit.js';

/** Firm-private bid features run on Claude only (D-5b), so the bid tests answer in Claude's format. */
function useClaude(): void {
  setAppSetting('anthropic_api_key', 'sk-ant-test-phase34');
}

/** The text of a request message, which Claude may send as content blocks. */
function messageText(content: unknown): string {
  return typeof content === 'string' ? content : JSON.stringify(content ?? '');
}

/** Claude (Anthropic format) reply for a body written in the OpenAI shape: firm-private features run on Claude only. */
function makeClaudeResponse(body: {
  choices: Array<{ message: { content: string } }>;
  usage?: { prompt_tokens: number; prompt_cache_hit_tokens?: number; completion_tokens: number };
}): Response {
  return makeJsonResponse({
    content: [{ type: 'text', text: body.choices[0].message.content }],
    usage: {
      input_tokens: body.usage?.prompt_tokens ?? 0,
      cache_read_input_tokens: body.usage?.prompt_cache_hit_tokens ?? 0,
      output_tokens: body.usage?.completion_tokens ?? 0
    }
  });
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('Phases 3 & 4: Deep RFP Context, AI Studio Automation, Telemetry, Spend Cap & Off-Peak', () => {
  const tenderId = 'tender-p34-test';
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-p34-'));

  beforeEach(() => {
    initDatabase();
    resetTextAiCooldownForTests();
    setTextAiFetchForTests(null);

    db.prepare('DELETE FROM ai_usage_logs').run();
    db.prepare('DELETE FROM tenders WHERE id IN (?, ?)').run(tenderId, 'tender-p34-track');
    db.prepare('DELETE FROM companies WHERE id LIKE ?').run('comp-p34-%');
    db.prepare('DELETE FROM filtered_tenders WHERE id LIKE ?').run('filt-p34-%');

    setAppSetting('deepseek_api_key', 'sk-test-phase34');
    setAppSetting('deepseek_model', 'deepseek-flash');
    setAppSetting('anthropic_api_key', null);
    setAppSetting('text_ai_tool_models', null);
    setAiDailySpendCapUsd(null);
    setAiOffPeakBatchOnly(false);
    setAutoPrepareOnTrackEnabled(false);
    setAppSetting('gemini_api_key', null);
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    db.prepare('DELETE FROM ai_usage_logs').run();
    db.prepare('DELETE FROM tenders WHERE id IN (?, ?)').run(tenderId, 'tender-p34-track');
    db.prepare('DELETE FROM companies WHERE id LIKE ?').run('comp-p34-%');
    db.prepare('DELETE FROM filtered_tenders WHERE id LIKE ?').run('filt-p34-%');
    setAiDailySpendCapUsd(null);
    setAiOffPeakBatchOnly(false);
    setAutoPrepareOnTrackEnabled(false);
  });

  function seedRichRfpTender(id: string = tenderId) {
    const comp = upsertCompany({
      id: 'comp-p34-lead',
      legal_name: 'Horizon Systems Pvt Ltd',
      short_name: 'Horizon Sys',
      ntn: '3344556-7',
      secp_no: 'SECP-7788',
      pec_pseb_regs: 'PEC C3 EE11'
    });
    upsertKnowledgeCard({
      company_id: comp.id,
      card_type: 'statutory_proof',
      title: 'PEC C3 Certificate',
      verified: 1,
      valid_until: '2028-12-31',
      fields: { summary: 'Valid PEC C3 EE11 license' }
    });
    upsertKnowledgeCard({
      company_id: comp.id,
      card_type: 'project_credential',
      title: '2MW Grid-Tie Microgrid — UET Lahore',
      verified: 1,
      fields: { summary: 'PKR 240M completed turnkey project' }
    });

    const tailRequirementMarker = 'CRITICAL_REQUIREMENT_AT_CHAR_32000: ISO 27001 & FBR Active Taxpayer mandatory';
    const padding =
      'General technical specification paragraph covering cabling, earthing, and SCADA telemetry. '.repeat(260);
    const longExtractedText = [
      'SECTION 1. INVITATION FOR BIDS',
      'Design, Supply & Commissioning of Smart Campus Microgrid.',
      padding,
      'ELIGIBILITY CRITERIA:',
      tailRequirementMarker,
      'SECTION 5. PRESCRIBED FORMS',
      'TECH-1: Bidder Information Sheet',
      'Power of Attorney for Authorized Signatory',
      'Compliance Schedule Annex-K for Smart Telemetry'
    ].join('\n');

    db.prepare(
      `
      INSERT INTO tenders (
        id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url,
        pipeline_status, closing_date_formatted, bid_brief, extracted_text
      ) VALUES (?, ?, 'RFP-P34-2026', 'Smart Campus Solar Microgrid & SCADA', 'UET Lahore', 'epms_ppra', 'Federal PPRA (EPMS)', 'https://example.com/p34',
        'Preparing Bid', '28 Dec 2027', ?, ?)
    `
    ).run(
      id,
      id,
      JSON.stringify({
        bidSecurityAmount: '2% CDR',
        tenderFee: 'PKR 5,000',
        requiredRegistrations: ['PEC C3', 'NTN'],
        requiredExperience: '2 microgrid projects',
        deliverablesSummary: ['Design', 'SCADA', 'Testing'],
        bidMethod: 'QCBS'
      }),
      longExtractedText
    );

    return { comp, tailRequirementMarker };
  }

  it('orders prompts with Firm Vault prefix before full 48k RFP digest and forwards late RFP text across Gap Analysis, Packs, Outlines & Redrafts', async () => {
    const { comp, tailRequirementMarker } = seedRichRfpTender();
    const tender = getTenderById(tenderId)!;

    const prefix = buildSharedBidContextPrefix({
      tender,
      extractedText: 'Header\n' + 'x'.repeat(25_000) + `\n${tailRequirementMarker}\n` + 'y'.repeat(10_000),
      companies: [comp],
      verifiedCards: [],
      maxRfpChars: 48_000
    });
    expect(prefix.indexOf('=== FIRM VAULT CONTEXT ===')).toBeLessThan(
      prefix.indexOf('=== TENDER & FULL RFP CONTEXT ===')
    );
    expect(prefix).toContain(tailRequirementMarker);

    useClaude();
    const capturedPrompts: string[] = [];
    setTextAiFetchForTests(async (_url, init) => {
      const parsedBody = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content: unknown }>;
      };
      const userMsg = messageText(parsedBody.messages?.find(m => m.role === 'user')?.content);
      capturedPrompts.push(userMsg);

      if (userMsg.includes('TASK: COMPLIANCE GAP AUDIT')) {
        return makeClaudeResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'Team satisfies PEC C3 and NTN; confirm ISO 27001 proof.',
                  overall_readiness: 'gaps_found',
                  gaps: [
                    {
                      area: 'Certification',
                      requirement: 'ISO 27001',
                      description: 'RFP tail clause requires ISO 27001.',
                      risk_level: 'medium',
                      recommendation: 'Upload ISO 27001 certificate to Firm Vault.'
                    }
                  ]
                })
              }
            }
          ],
          usage: { prompt_tokens: 1200, prompt_cache_hit_tokens: 800, completion_tokens: 180 }
        });
      }

      if (userMsg.includes('TASK: TAILORED DOCUMENT OUTLINE')) {
        return makeClaudeResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  sections: [
                    { heading: '1. SCADA Architecture Compliance', notes: 'Address Annex-K telemetry' },
                    { heading: '2. Microgrid Protection Plan', notes: 'Detail islanding relays' },
                    { heading: '3. ISO 27001 Security Controls', notes: 'Reference security clause' },
                    { heading: '4. Delivery Schedule & Milestones', notes: '180-day commissioning plan' }
                  ]
                })
              }
            }
          ],
          usage: { prompt_tokens: 1200, prompt_cache_hit_tokens: 1000, completion_tokens: 150 }
        });
      }

      return makeClaudeResponse({
        choices: [
          {
            message: {
              content:
                '## Tailored Technical Response\n\nHorizon Systems Pvt Ltd addresses SCADA & Microgrid scope using verified UET Lahore credentials.'
            }
          }
        ],
        usage: { prompt_tokens: 1400, prompt_cache_hit_tokens: 1100, completion_tokens: 220 }
      });
    });

    const gapReport = await analyzeTenderComplianceGaps(tenderId);
    expect(gapReport?.overall_readiness).toBe('gaps_found');
    expect(gapReport?.gaps[0]?.requirement).toBe('ISO 27001');

    const pack = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
    expect(pack?.content_markdown).toContain('Horizon Systems Pvt Ltd');

    const outlineRes = await createCustomOutlineDraftWithAi({
      tenderId,
      title: 'SCADA Compliance Note',
      topic: 'Telemetry & ISO 27001'
    });
    expect(outlineRes?.mode).toBe('ai');
    expect(outlineRes?.draft.outline_json).toHaveLength(4);

    const redraftRes = await redraftProposalSection({
      tenderId,
      sectionHeading: 'SCADA Telemetry',
      instructions: 'Confirm Annex-K compliance'
    });
    expect(redraftRes?.mode).toBe('ai');

    // Every single prompt started with Firm Vault before Full RFP Digest AND included text past 15,000 chars
    expect(capturedPrompts).toHaveLength(4);
    for (const prompt of capturedPrompts) {
      expect(prompt.indexOf('=== FIRM VAULT CONTEXT ===')).toBeLessThan(
        prompt.indexOf('=== TENDER & FULL RFP CONTEXT ===')
      );
      expect(prompt).toContain(tailRequirementMarker);
    }
  });

  it('detects hybrid regex + AI RFP forms, runs one-click Prepare Bid, and honors autoPrepareOnTrack on status transition', async () => {
    seedRichRfpTender();
    useClaude();
    setTextAiFetchForTests(async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content: unknown }>;
      };
      const userPrompt = messageText(body.messages?.find(m => m.role === 'user')?.content);

      if (userPrompt.includes('List ALL prescribed forms')) {
        return makeClaudeResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  forms: [
                    // Duplicate TECH-1 should be deduplicated cleanly
                    { form_code: 'TECH-1', title: 'Bidder Info Duplicate', target_pack: 'pack3_technical' },
                    {
                      form_code: 'ANNEX-K',
                      title: 'Compliance Schedule Annex-K for Smart Telemetry',
                      target_pack: 'pack3_technical',
                      page_range: 'p. 9'
                    }
                  ]
                })
              }
            }
          ],
          usage: { prompt_tokens: 900, prompt_cache_hit_tokens: 0, completion_tokens: 120 }
        });
      }

      if (userPrompt.includes('TASK: COMPLIANCE GAP AUDIT')) {
        return makeClaudeResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'Ready with verified PEC C3 and microgrid credentials.',
                  overall_readiness: 'ready',
                  gaps: []
                })
              }
            }
          ],
          usage: { prompt_tokens: 1000, prompt_cache_hit_tokens: 500, completion_tokens: 100 }
        });
      }

      return makeClaudeResponse({
        choices: [{ message: { content: '# Pack 1 — Go/No-Go\n\nVerified Lead: Horizon Systems Pvt Ltd' } }],
        usage: { prompt_tokens: 1100, prompt_cache_hit_tokens: 900, completion_tokens: 140 }
      });
    });

    const detected = await detectRfpPrescribedFormsWithAi(tenderId);
    expect(detected.mode).toBe('hybrid_ai');
    expect(detected.forms.filter(f => f.form_code === 'TECH-1')).toHaveLength(1);
    expect(detected.forms.some(f => f.form_code === 'ANNEX-K')).toBe(true);

    // Clear forms so prepareBidWorkspace exercises every step (lead + gap + forms + pack1)
    db.prepare('DELETE FROM rfp_forms WHERE tender_id = ?').run(tenderId);

    const app = createApp();
    const prepRes = await request(app).post(`/api/proposals/${tenderId}/prepare-bid`).send({});
    expect(prepRes.status).toBe(200);
    expect(prepRes.body.success).toBe(true);
    expect(prepRes.body.steps).toEqual({
      leadAssigned: true,
      gapAnalysisRan: true,
      formsDetected: true,
      pack1Generated: true,
      technicalPackGenerated: false
    });
    expect(getTenderBidTeam(tenderId)).toHaveLength(1);
    expect(listProposalDrafts(tenderId).some(d => d.pack_type === 'pack1_gonogo')).toBe(true);
    expect(listRfpForms(tenderId).some(f => f.form_code === 'ANNEX-K')).toBe(true);

    // Idempotent second call without force skips already-completed steps
    const repeatRes = await request(app).post(`/api/proposals/${tenderId}/prepare-bid`).send({});
    expect(repeatRes.status).toBe(200);
    expect(repeatRes.body.steps.leadAssigned).toBe(false);
    expect(repeatRes.body.steps.gapAnalysisRan).toBe(false);
    expect(repeatRes.body.steps.formsDetected).toBe(false);
    expect(repeatRes.body.steps.pack1Generated).toBe(false);

    // Opt-in Auto-Prepare on Track via PATCH /api/tenders/:id/status
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES ('tender-p34-track', 'tender-p34-track', 'Grid Transformer Supply', 'MEPCO', 'epms_ppra', 'Federal PPRA', 'https://example.com/t2', 'New Opportunity')`
    ).run();
    setAutoPrepareOnTrackEnabled(true);

    const statusRes = await request(app).patch('/api/tenders/tender-p34-track/status').send({ status: 'Under Review' });
    expect(statusRes.status).toBe(200);

    await vi.waitFor(
      () => {
        const refreshed = getTenderById('tender-p34-track');
        expect(refreshed?.gap_report).toBeTruthy();
        expect(listProposalDrafts('tender-p34-track').some(d => d.pack_type === 'pack1_gonogo')).toBe(true);
      },
      { timeout: 5000 }
    );
  });

  it('tracks tokens, cache hits & cost in ai_usage_logs, exposes GET /api/ai/usage & /api/storage, and enforces dailySpendCapUsd', async () => {
    expect(getSchemaVersion(db)).toBeGreaterThanOrEqual(24);

    let fetchCount = 0;
    setTextAiFetchForTests(async () => {
      fetchCount++;
      if (fetchCount === 1) {
        return makeJsonResponse({
          choices: [{ message: { content: 'Structured reply' } }],
          usage: {
            prompt_tokens: 100_000,
            prompt_cache_hit_tokens: 75_000,
            completion_tokens: 20_000
          }
        });
      }
      return makeJsonResponse({
        choices: [{ message: { content: '{"title":"Scanned NIT"}' } }],
        usage: {
          prompt_tokens: 10_000,
          prompt_tokens_details: { cached_tokens: 5_000 },
          completion_tokens: 1_000
        }
      });
    });

    const textOut = await callTextAiCompletionDetailed({
      userPrompt: 'Summarize tender scope',
      privacyClass: 'public_tender',
      toolId: 'tender_summary'
    });
    expect(textOut?.usage?.cacheHitTokens).toBe(75_000);

    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFElEQVR4nGP8//8/AymAiYpgVAAAjTgBAX3rP5EAAAAASUVORK5CYII=',
      'base64'
    );
    const visionOut = await callOpenAiVisionExtraction({
      toolId: 'vision_ocr',
      buffer: tinyPng,
      mimeType: 'image/png',
      userPrompt: 'Extract NIT'
    });
    expect(visionOut?.text).toContain('Scanned NIT');

    const app = createApp();
    const usageRes = await request(app).get('/api/ai/usage?days=7');
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.today.calls).toBe(2);
    expect(usageRes.body.today.promptTokens).toBe(110_000);
    expect(usageRes.body.today.cacheHitTokens).toBe(80_000);
    expect(usageRes.body.today.cacheHitRatePct).toBeCloseTo(72.7, 1);
    expect(usageRes.body.today.estimatedCostUsd).toBeGreaterThan(0);
    expect(usageRes.body.byTool).toHaveLength(2);
    expect(usageRes.body.byModel[0].model).toBe('deepseek-flash');

    const storageRes = await request(app).get('/api/storage');
    expect(storageRes.status).toBe(200);
    expect(storageRes.body.ai_usage.today.calls).toBe(2);

    // Setting daily spend cap at $0.01 blocks live Text AI, Vision OCR, and daily AI-text budget
    const budgetSaveRes = await request(app)
      .post('/api/system/ingest-budgets')
      .send({ dailySpendCapUsd: 0.01, offPeakBatchOnly: true, autoPrepareOnTrack: true });
    expect(budgetSaveRes.status).toBe(200);
    expect(budgetSaveRes.body.budgets.dailySpendCapUsd).toBe(0.01);
    expect(budgetSaveRes.body.budgets.offPeakBatchOnly).toBe(true);
    expect(budgetSaveRes.body.budgets.autoPrepareOnTrack).toBe(true);

    // Record another $0.02 worth of usage so cap is exceeded deterministically regardless of peak/off-peak clock
    recordAiUsage({
      toolId: 'proposal_studio',
      provider: 'openai',
      model: 'deepseek-v4-pro',
      promptTokens: 50_000,
      cacheHitTokens: 0,
      completionTokens: 10_000
    });
    expect(getTodayAiSpendUsd()).toBeGreaterThanOrEqual(0.01);

    const callsBeforeBlocked = fetchCount;
    expect(tryConsumeDailyAiText()).toBe(false);
    expect(
      await callTextAiCompletionDetailed({ userPrompt: 'Should be blocked', privacyClass: 'public_tender' })
    ).toBeNull();
    expect(
      await callOpenAiVisionExtraction({ buffer: tinyPng, mimeType: 'image/png', userPrompt: 'Blocked vision' })
    ).toBeNull();
    expect(fetchCount).toBe(callsBeforeBlocked);

    // Explicit model probe via /api/ai/test (configOverride.model) bypasses daily cap check so diagnostics still work
    const testProbeRes = await request(app)
      .post('/api/ai/test')
      .send({ provider: 'deepseek', model: 'deepseek-flash', mode: 'text' });
    expect(testProbeRes.status).toBe(200);
    expect(testProbeRes.body.ok).toBe(true);
    expect(getAiUsageSummary().today.calls).toBe(3); // Probe call did NOT increment telemetry
  });

  it('defers the tender fit check to the DeepSeek off-peak UTC window', async () => {
    setAiOffPeakBatchOnly(true);
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T03:00:00Z'))).toBe(false); // Mon morning peak (08:00 PKT)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T07:00:00Z'))).toBe(false); // Mon afternoon peak (12:00 PKT)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T10:00:00Z'))).toBe(true); // Mon off-peak (15:00 PKT)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-12T08:00:00Z'))).toBe(true); // Saturday 24h off-peak

    db.prepare(
      `INSERT INTO filtered_tenders (id, canonical_id, title, portal_id, portal_name, direct_url, reason)
       VALUES ('filt-p34-1', 'filt-p34-1', 'Solar Inverter Supply', 'epms_ppra', 'Federal PPRA', 'https://example.com/f1', 'no_keyword')`
    ).run();

    let aiCalls = 0;
    setTextAiFetchForTests(async () => {
      aiCalls++;
      return makeJsonResponse({
        choices: [{ message: { content: JSON.stringify({ results: [{ n: 1, fit: 20, why: 'goods only' }] }) } }],
        usage: { prompt_tokens: 120, prompt_cache_hit_tokens: 0, completion_tokens: 10 }
      });
    });

    // Peak UTC time (07:00 UTC = 12:00 PKT Mon) -> defers without calling the AI
    const peakReport = await runTenderFitCheck({ nowMs: Date.parse('2026-12-07T07:00:00Z') });
    expect(peakReport.skipped).toBe('waiting_for_offpeak');
    expect(aiCalls).toBe(0);

    // Off-peak UTC time (10:30 UTC = 15:30 PKT Mon) -> scores the filtered-out listing
    vi.useFakeTimers({ now: Date.parse('2026-12-07T10:30:00Z'), toFake: ['Date'] });
    const offPeakReport = await runTenderFitCheck();
    vi.useRealTimers();
    expect(offPeakReport.skipped).toBeUndefined();
    expect(offPeakReport.checked).toBe(1);
    expect(aiCalls).toBe(1);
  });

  fs.rmSync(tempRoot, { recursive: true, force: true });
  void closeDatabase;
});
