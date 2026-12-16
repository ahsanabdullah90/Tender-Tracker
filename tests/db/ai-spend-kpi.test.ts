import { beforeEach, describe, expect, it } from 'vitest';
import { db, getKpiStats, initDatabase, recordAiUsage, setAiDailySpendCapUsd } from '../../src/server/db/index.js';

describe('KPI stats: AI spend against the daily cap (F2-4)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM ai_usage_logs').run();
    setAiDailySpendCapUsd(null);
  });

  it("reports the cap, today's spend and whether the cap is reached", () => {
    setAiDailySpendCapUsd(0.01);
    expect(getKpiStats().aiSpend).toMatchObject({ capUsd: 0.01, spentUsd: 0, capReached: false });
    recordAiUsage({
      toolId: 'tender_fit',
      provider: 'openai',
      model: 'deepseek-v4-pro',
      promptTokens: 50_000,
      completionTokens: 10_000
    });
    const spend = getKpiStats().aiSpend!;
    expect(spend.spentUsd).toBeGreaterThan(0.01);
    expect(spend.capReached).toBe(true);
  });

  it('never says the cap is reached when the cap is switched off', () => {
    setAiDailySpendCapUsd(0);
    recordAiUsage({
      toolId: 'tender_fit',
      provider: 'openai',
      model: 'deepseek-v4-pro',
      promptTokens: 50_000,
      completionTokens: 10_000
    });
    expect(getKpiStats().aiSpend).toMatchObject({ capUsd: 0, capReached: false });
  });
});
