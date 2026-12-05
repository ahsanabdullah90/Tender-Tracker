import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const generate = vi.hoisted(() => vi.fn<() => Promise<string | null>>());
vi.mock('../../src/server/services/geminiClient.js', () => ({
  getAiClient: () => ({}),
  generateWithFallback: generate
}));

import { db, initDatabase, setAppSetting } from '../../src/server/db/index.js';
import { listFilteredTenders, recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import { saveDomainTrack } from '../../src/server/db/repositories/tracksRepo.js';
import { runWorthALookCheck, WORTH_A_LOOK_LAST_RUN_SETTING } from '../../src/server/services/worthALook.js';

const PREFIX = 'wal-';
const record = (id: string, title: string, closing = '2099-01-15T09:00:00.000Z') =>
  recordFilteredTender({
    id: `${PREFIX}${id}`,
    title,
    portal_id: 'punjab_eproc',
    closing_date: closing,
    reason: 'no_keyword'
  });

describe('Daily "worth a look" check (MATCH-10)', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM filtered_tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    db.prepare(`DELETE FROM app_settings WHERE key IN ('${WORTH_A_LOOK_LAST_RUN_SETTING}', 'gemini_api_key')`).run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    generate.mockReset();
    saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] }, { rescore: false });
  });
  afterEach(cleanup);

  it('sends the open titles once to Gemini and flags the ones it picks', async () => {
    setAppSetting('gemini_api_key', 'test-key');
    record('a', 'Solarization of girls high school');
    record('b', 'Purchase of tyres for ambulances');
    record('closed', 'Solar lights', '2020-01-01T09:00:00.000Z');
    generate.mockResolvedValue(JSON.stringify({ fits: [1] }));

    const report = await runWorthALookCheck();

    expect(report).toEqual({ checked: 2, flagged: 1, usedAi: true });
    const prompt = JSON.stringify(generate.mock.calls[0]);
    expect(prompt).toContain('Solarization of girls high school');
    expect(prompt).not.toContain('Solar lights');
    const page = listFilteredTenders({ worthOnly: true });
    expect(page.items.map(i => i.id)).toEqual([`${PREFIX}a`]);
    expect(page.summary.worthALook).toBe(1);
    expect(page.items[0].similarity).not.toBeNull();

    // Once a day, and a checked title is never sent again.
    expect((await runWorthALookCheck()).skipped).toBe('already_ran_today');
    expect((await runWorthALookCheck({ force: true })).skipped).toBe('nothing_to_check');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('falls back to the similarity score without a key', async () => {
    record('a', 'Solar panels for school');
    const report = await runWorthALookCheck();
    expect(report.usedAi).toBe(false);
    expect(report.checked).toBe(1);
    expect(generate).not.toHaveBeenCalled();
  });
});
