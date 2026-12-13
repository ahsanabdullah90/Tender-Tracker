import { describe, it, expect, beforeEach, vi } from 'vitest';

/** AI-8: the one gate every firm-private AI feature passes before a paid text call. */
const state = vi.hoisted(() => ({ disabled: new Set<string>(), keyed: new Set<string>() }));

vi.mock('../../src/server/db/index.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/db/index.js')>()),
  isAiToolEnabled: (toolId: string) => !state.disabled.has(toolId),
  hasTextAiKeyForTool: (toolId: string) => state.keyed.has(toolId)
}));

import { initDatabase } from '../../src/server/db/index.js';
import { setAppSetting } from '../../src/server/db/repositories/systemRepo.js';
import { getDailyAiTextUsage, tryStartAiTextCall } from '../../src/server/services/ingestBudget.js';

describe('tryStartAiTextCall', () => {
  beforeEach(() => {
    initDatabase();
    state.disabled.clear();
    state.keyed.clear();
    setAppSetting('ingest_ai_text_calls_per_day', '100');
  });

  it('spends one daily call only when the feature is on and has a text connection', () => {
    state.keyed.add('gap_analysis');
    const before = getDailyAiTextUsage().used;
    expect(tryStartAiTextCall('gap_analysis')).toBe(true);
    expect(getDailyAiTextUsage().used).toBe(before + 1);
  });

  it('refuses without spending when the feature is switched off or has no connection', () => {
    const before = getDailyAiTextUsage().used;
    expect(tryStartAiTextCall('gap_analysis')).toBe(false);
    state.keyed.add('gap_analysis');
    state.disabled.add('gap_analysis');
    expect(tryStartAiTextCall('gap_analysis')).toBe(false);
    expect(getDailyAiTextUsage().used).toBe(before);
  });

  it('reads the on/off switch from a second tool when given (forms detection follows Proposal Studio)', () => {
    state.keyed.add('tender_summary');
    state.disabled.add('proposal_studio');
    expect(tryStartAiTextCall('tender_summary', 'proposal_studio')).toBe(false);
    state.disabled.clear();
    expect(tryStartAiTextCall('tender_summary', 'proposal_studio')).toBe(true);
  });

  it('refuses once the daily call budget is used up', () => {
    state.keyed.add('gap_analysis');
    setAppSetting('ingest_ai_text_calls_per_day', String(getDailyAiTextUsage().used));
    expect(tryStartAiTextCall('gap_analysis')).toBe(false);
  });
});
