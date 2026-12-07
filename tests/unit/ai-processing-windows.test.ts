import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  db,
  estimateAiCallCostUsd,
  getAiProcessingWindowConfig,
  initDatabase,
  setAiProcessingWindowConfig,
  setAppSetting
} from '../../src/server/db/index.js';
import {
  getNextAiWindowOpenLabel,
  isAiProcessingWindowOpen,
  isWithinCustomPktWindows,
  isWithinDeepSeekOffPeakUtc,
  parsePktTimeMinutes
} from '../../src/shared/aiSchedule.js';
import { AI_TOOL_IDS, DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS } from '../../src/shared/aiTools.js';
import { runWorthALookCheck, WORTH_A_LOOK_LAST_RUN_SETTING } from '../../src/server/services/worthALook.js';

describe('AI Processing Windows, DeepSeek V4 Off-Peak Schedule & 10-Tool Split', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM filtered_tenders WHERE id LIKE ?').run('filt-win-%');
    setAiProcessingWindowConfig({ mode: 'always', windows: [] });
    setAppSetting(WORTH_A_LOOK_LAST_RUN_SETTING, null);
    setAppSetting('deepseek_api_key', null);
    setAppSetting('gemini_api_key', null);
  });

  afterEach(() => {
    db.prepare('DELETE FROM filtered_tenders WHERE id LIKE ?').run('filt-win-%');
    setAiProcessingWindowConfig({ mode: 'always', windows: [] });
    setAppSetting(WORTH_A_LOOK_LAST_RUN_SETTING, null);
  });

  it('defaults fresh installations to DeepSeek 50% off-peak mode and persists explicit 24/7 override', () => {
    setAppSetting('ai_processing_window_mode', null);
    setAppSetting('ai_processing_windows', null);
    setAppSetting('ai_offpeak_batch_only', null);

    expect(getAiProcessingWindowConfig()).toEqual({ mode: 'deepseek_offpeak', windows: [] });

    setAiProcessingWindowConfig({ mode: 'always' });
    expect(getAiProcessingWindowConfig()).toEqual({ mode: 'always', windows: [] });
  });

  it('assigns all 10 AI tools practical DeepSeek V4 defaults (Pro on Studio/Gaps, Flash on 8 tools)', () => {
    for (const toolId of AI_TOOL_IDS) {
      expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS[toolId]?.model).toBeTruthy();
    }
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.proposal_studio?.model).toBe('deepseek-v4-pro');
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.gap_analysis?.model).toBe('deepseek-v4-pro');
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.vault_extract?.model).toBe('deepseek-flash');
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.vault_ocr?.model).toBe('deepseek-flash');
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.vision_ocr?.model).toBe('deepseek-flash');
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.auto_brief?.model).toBe('deepseek-flash');
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.tender_summary?.model).toBe('deepseek-flash');
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.keyword_assist?.model).toBe('deepseek-flash');
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.worth_a_look?.model).toBe('deepseek-flash');
    expect(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS.scraper_heal?.model).toBe('deepseek-flash');
  });

  it('evaluates official DeepSeek V4 Peak vs 50%-Off-Peak UTC schedule accurately', () => {
    // 2026-12-07 is a Monday
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T00:59:00Z'))).toBe(true); // 05:59 PKT (Off-Peak)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T01:00:00Z'))).toBe(false); // 06:00 PKT (Morning Peak)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T03:59:00Z'))).toBe(false); // 08:59 PKT (Morning Peak)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T04:00:00Z'))).toBe(true); // 09:00 PKT (Mid-Morning Off-Peak)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T05:59:00Z'))).toBe(true); // 10:59 PKT (Mid-Morning Off-Peak)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T06:00:00Z'))).toBe(false); // 11:00 PKT (Afternoon Peak)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T09:59:00Z'))).toBe(false); // 14:59 PKT (Afternoon Peak)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T10:00:00Z'))).toBe(true); // 15:00 PKT (Off-Peak!)
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-07T23:00:00Z'))).toBe(true); // 04:00 Tue PKT (Off-Peak)

    // 2026-12-12 is Saturday & 2026-12-13 is Sunday -> Off-Peak 24h even during 02:00/08:00 UTC!
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-12T02:00:00Z'))).toBe(true);
    expect(isWithinDeepSeekOffPeakUtc(Date.parse('2026-12-13T08:00:00Z'))).toBe(true);
  });

  it('handles custom PKT windows including overnight wrap-around and computes next opening label', () => {
    expect(parsePktTimeMinutes('15:00')).toBe(900);
    expect(parsePktTimeMinutes('24:00')).toBe(1440);
    expect(parsePktTimeMinutes('25:00')).toBeNull();

    const nightAndWeekend = [
      { id: 'w1', label: 'Night', days: [1, 2, 3, 4, 5], startPkt: '21:00', endPkt: '06:00' },
      { id: 'w2', label: 'Sat', days: [6], startPkt: '00:00', endPkt: '24:00' }
    ];

    // Monday 22:00 PKT = 17:00 UTC -> inside overnight Mon window
    expect(isWithinCustomPktWindows(nightAndWeekend, Date.parse('2026-12-07T17:00:00Z'))).toBe(true);
    // Tuesday 04:00 PKT = 2026-12-07T23:00Z -> inside Monday overnight spill before 06:00 PKT
    expect(isWithinCustomPktWindows(nightAndWeekend, Date.parse('2026-12-07T23:00:00Z'))).toBe(true);
    // Monday 14:00 PKT = 09:00 UTC -> outside
    expect(isWithinCustomPktWindows(nightAndWeekend, Date.parse('2026-12-07T09:00:00Z'))).toBe(false);
    // Saturday 13:00 PKT = 2026-12-12T08:00Z -> inside weekend 00:00..24:00
    expect(isWithinCustomPktWindows(nightAndWeekend, Date.parse('2026-12-12T08:00:00Z'))).toBe(true);

    expect(
      getNextAiWindowOpenLabel({ mode: 'custom', windows: nightAndWeekend }, Date.parse('2026-12-07T09:00:00Z'))
    ).toBe('21:00 PKT');
    expect(
      getNextAiWindowOpenLabel({ mode: 'deepseek_offpeak', windows: [] }, Date.parse('2026-12-07T07:00:00Z'))
    ).toBe('15:00 PKT');
  });

  it('calculates exact DeepSeek V4 peak vs off-peak 50% discount rates', () => {
    const flashPeak = estimateAiCallCostUsd({
      model: 'deepseek-flash',
      promptTokens: 2_000_000,
      cacheHitTokens: 1_000_000,
      completionTokens: 1_000_000,
      isOffPeakUtc: false
    });
    const flashOffPeak = estimateAiCallCostUsd({
      model: 'deepseek-flash',
      promptTokens: 2_000_000,
      cacheHitTokens: 1_000_000,
      completionTokens: 1_000_000,
      isOffPeakUtc: true
    });
    // Peak: 1M * 0.30 + 1M * 0.006 + 1M * 1.20 = $1.506000; Off-peak = half = $0.753000
    expect(flashPeak).toBeCloseTo(1.506, 6);
    expect(flashOffPeak).toBeCloseTo(0.753, 6);

    const proPeak = estimateAiCallCostUsd({
      model: 'deepseek-v4-pro',
      promptTokens: 2_000_000,
      cacheHitTokens: 1_000_000,
      completionTokens: 1_000_000,
      isOffPeakUtc: false
    });
    const proOffPeak = estimateAiCallCostUsd({
      model: 'deepseek-v4-pro',
      promptTokens: 2_000_000,
      cacheHitTokens: 1_000_000,
      completionTokens: 1_000_000,
      isOffPeakUtc: true
    });
    // Peak: 1.32 + 0.044 + 3.96 = $5.324; Off-peak = half = $2.662
    expect(proPeak).toBeCloseTo(5.324, 6);
    expect(proOffPeak).toBeCloseTo(2.662, 6);
  });

  it('persists custom AI processing windows via API and gates Worth-a-Look outside the window', async () => {
    const app = createApp();
    const saveRes = await request(app)
      .post('/api/system/ingest-budgets')
      .send({
        processingWindowMode: 'custom',
        processingWindows: [
          { id: 'w-eve', label: 'Evening only', days: [1, 2, 3, 4, 5], startPkt: '18:00', endPkt: '23:00' }
        ]
      });
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.budgets.processingWindowMode).toBe('custom');
    expect(saveRes.body.budgets.processingWindows).toHaveLength(1);
    expect(getAiProcessingWindowConfig().mode).toBe('custom');

    const usageRes = await request(app).get('/api/ai/usage');
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.processingWindowMode).toBe('custom');
    expect(usageRes.body.processingWindows[0].startPkt).toBe('18:00');

    // Also rejects malformed time window
    const badRes = await request(app)
      .post('/api/system/ingest-budgets')
      .send({
        processingWindowMode: 'custom',
        processingWindows: [{ id: 'bad', label: 'Bad', days: [1], startPkt: '99:00', endPkt: '23:00' }]
      });
    expect(badRes.status).toBe(400);

    db.prepare(
      `INSERT INTO filtered_tenders (id, canonical_id, title, portal_id, portal_name, direct_url, reason)
       VALUES ('filt-win-1', 'filt-win-1', 'Solar Inverter Supply', 'epms_ppra', 'Federal PPRA', 'https://example.com/fw1', 'no_keyword')`
    ).run();

    // Monday 14:00 PKT (09:00 UTC) is outside 18:00–23:00 PKT -> deferred
    const outsideRes = await runWorthALookCheck({ nowMs: Date.parse('2026-12-07T09:00:00Z') });
    expect(outsideRes.skipped).toBe('waiting_for_offpeak');
    expect(isAiProcessingWindowOpen(getAiProcessingWindowConfig(), Date.parse('2026-12-07T09:00:00Z'))).toBe(false);

    // Monday 19:30 PKT (14:30 UTC) is inside 18:00–23:00 PKT -> runs
    const insideRes = await runWorthALookCheck({ nowMs: Date.parse('2026-12-07T14:30:00Z') });
    expect(insideRes.skipped).toBeUndefined();
    expect(insideRes.checked).toBe(1);
  });
});
