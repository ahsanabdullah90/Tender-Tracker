import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase, setAppSetting, setFitProfile } from '../../src/server/db/index.js';
import { runFitTasks } from '../../src/server/runtime/schedulerTasks.js';
import {
  getFitProfileSuggestion,
  resetFitTuneStateForTests,
  runFitProfileTuneUp
} from '../../src/server/services/fitProfileTuner.js';
import { resetTenderFitStateForTests } from '../../src/server/services/tenderFit.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-13T10:00:00Z');
const sent: string[] = [];

/** Fake Claude: answers every call with the same suggested text. */
function answer(text: string) {
  setTextAiFetchForTests(async (_url, init) => {
    sent.push(String(init.body));
    return new Response(
      JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ text, reasons: ['You passed five'] }) }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  });
}

/** A tender scored 85 that the operator passed: one disagreement. */
function addPass(n: number, decidedAt = '2026-12-12 09:00:00', source = 'inbox') {
  const id = `t-tune-${n}`;
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url,
                          pipeline_status, ingestion_status, fit_score, fit_checked_at)
     VALUES (?, ?, ?, 'NHA', 'sppra', 'SPPRA', 'https://example.com', 'Passed', 'ready', 85, CURRENT_TIMESTAMP)`
  ).run(id, id, `Supervision consultancy ${n}`);
  db.prepare(
    `INSERT INTO triage_decisions (id, tender_id, decision, new_status, source, title, decided_at, fit_score)
     VALUES (?, ?, 'pass', 'Passed', ?, ?, ?, 85)`
  ).run(`d-${n}`, id, source, `Supervision consultancy ${n}`, decidedAt);
}

describe('Weekly line-of-work suggestion (MATCH-10)', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM tenders').run();
    db.prepare('DELETE FROM triage_decisions').run();
    db.prepare('DELETE FROM ai_usage_logs').run();
    db.prepare(`DELETE FROM app_settings WHERE key LIKE 'ai_fit_%' OR key = 'anthropic_api_key'`).run();
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    resetTenderFitStateForTests();
    resetFitTuneStateForTests();
    sent.length = 0;
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    setAppSetting('anthropic_api_key', 'sk-ant-tune-test');
    setFitProfile('We train teachers.');
    answer('We train teachers. We do not supervise construction.');
  });
  afterEach(cleanup);

  it('waits for five disagreements, not counting bulk clean-ups', async () => {
    for (let n = 1; n <= 4; n++) addPass(n);
    addPass(5, '2026-12-12 09:00:00', 'bulk');
    expect(await runFitProfileTuneUp({ nowMs: NOW })).toBe('too_few');
    expect(sent).toHaveLength(0);
    addPass(6);
    expect(await runFitProfileTuneUp({ nowMs: NOW })).toBe('suggested');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Supervision consultancy 6');
    expect(sent[0]).not.toContain('Supervision consultancy 5');
    expect(getFitProfileSuggestion()).toEqual({
      text: 'We train teachers. We do not supervise construction.',
      reasons: ['You passed five'],
      created_at: '2026-12-13T10:00:00.000Z',
      based_on_decision_count: 5
    });
  });

  it('asks at most once a week, and only for new disagreements', async () => {
    for (let n = 1; n <= 5; n++) addPass(n);
    await runFitProfileTuneUp({ nowMs: NOW });
    for (let n = 6; n <= 10; n++) addPass(n, '2026-12-14 09:00:00');
    expect(await runFitProfileTuneUp({ nowMs: NOW + 6 * DAY })).toBe('not_due');
    expect(await runFitProfileTuneUp({ nowMs: NOW + 7 * DAY })).toBe('suggested');
    expect(await runFitProfileTuneUp({ nowMs: NOW + 15 * DAY })).toBe('too_few');
    expect(sent).toHaveLength(2);
  });

  it('stores nothing to apply when the AI keeps the text, and still waits a week', async () => {
    for (let n = 1; n <= 5; n++) addPass(n);
    answer('We train teachers.');
    expect(await runFitProfileTuneUp({ nowMs: NOW })).toBe('unchanged');
    expect(getFitProfileSuggestion()).toBeNull();
    expect(await runFitProfileTuneUp({ nowMs: NOW + DAY })).toBe('not_due');
  });

  it('runs from the scheduler after the fit check', async () => {
    for (let n = 1; n <= 5; n++) addPass(n);
    await runFitTasks();
    expect(getFitProfileSuggestion()?.text).toContain('We do not supervise construction.');
  });
});
