import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  countAwaitingFit,
  db,
  deleteTenders,
  getFitExamples,
  getFitLastRun,
  getFitMonthSpendUsd,
  getTenderById,
  getTendersAwaitingFit,
  initDatabase,
  invalidateGenericFitScore,
  recordAiUsage,
  resetFitChecks,
  saveDomainTrack,
  saveTenderFit,
  setAiDailySpendCapUsd,
  setAppSetting,
  setFitProfile
} from '../../src/server/db/index.js';
import { recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import { resetTenderFitStateForTests, runTenderFitCheck } from '../../src/server/services/tenderFit.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';

/** Peak and off-peak instants on Monday 7 December 2026. */
const PEAK = Date.parse('2026-12-07T07:00:00Z');

interface SentBody {
  model: string;
  thinking?: { type: string };
  messages: { content: string }[];
}

const sent: SentBody[] = [];

/** Fake DeepSeek: the score is the number written after "score" in each title. */
function answerByTitle(reply?: (n: number, title: string) => Record<string, unknown> | null) {
  setTextAiFetchForTests(async (_url, init) => {
    const body = JSON.parse(String(init.body)) as SentBody;
    sent.push(body);
    const results = body.messages[body.messages.length - 1].content
      .split('\n')
      .filter(line => line.startsWith('{"n":'))
      .map(line => JSON.parse(line) as { n: number; title: string })
      .map(({ n, title }) =>
        reply
          ? reply(n, title)
          : { n, fit: Number(/score (\d+)/.exec(title)?.[1] ?? 0), why: 'test', sector: 'Education', work: 'Training' }
      )
      .filter(Boolean);
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ results }) } }],
        usage: { prompt_tokens: 1000, completion_tokens: 100 }
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  });
}

function addTender(id: string, title: string, extra: Record<string, string | number> = {}) {
  const row: Record<string, string | number> = {
    id,
    canonical_id: id,
    title,
    organization: 'Works Department',
    portal_id: 'sppra',
    portal_name: 'SPPRA',
    direct_url: `https://example.com/${id}`,
    domain_tracks: '["Training"]',
    matched_keywords: '["training"]',
    closing_date: '2099-01-15T09:00:00.000Z',
    pipeline_status: 'New Opportunity',
    ingestion_status: 'ready',
    ...extra
  };
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO tenders (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(
    ...Object.values(row)
  );
}

function addListing(id: string, title: string, closing = '2099-01-15T09:00:00.000Z') {
  recordFilteredTender({
    id,
    title,
    organization: 'Works Department',
    portal_id: 'sppra',
    portal_name: 'SPPRA',
    direct_url: `https://example.com/${id}`,
    closing_date: closing,
    reason: 'no_keyword'
  });
}

const tenderRow = (id: string) => getTenderById(id)!;

describe('AI tender fit check (MATCH-10)', () => {
  const cleanup = () => {
    for (const table of ['tenders', 'filtered_tenders', 'deleted_tenders', 'ai_usage_logs', 'triage_decisions']) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
    db.prepare(
      `DELETE FROM app_settings WHERE key LIKE 'ai_fit_%' OR key LIKE 'bid_folders_%' OR key IN ('deepseek_api_key')`
    ).run();
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    resetTenderFitStateForTests();
    sent.length = 0;
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    setAppSetting('deepseek_api_key', 'sk-fit-test');
    answerByTitle();
  });
  afterEach(cleanup);

  it('does nothing without a key, and waits for off-peak hours', async () => {
    addTender('fit-a', 'Teacher training score 10');
    expect((await runTenderFitCheck({ nowMs: PEAK })).skipped).toBe('waiting_for_offpeak');
    setAppSetting('deepseek_api_key', null);
    expect((await runTenderFitCheck({ force: true })).skipped).toBe('not_connected');
    expect(sent).toHaveLength(0);
  });

  it('sends public fields with the line of work, on DeepSeek Flash with thinking off', async () => {
    setFitProfile('We train teachers.');
    addTender('fit-a', 'Teacher training score 80');
    await runTenderFitCheck({ force: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].model).toBe('deepseek-flash');
    expect(sent[0].thinking).toEqual({ type: 'disabled' });
    expect(sent[0].messages[1].content).toContain('We train teachers.');
    expect(sent[0].messages[1].content).toContain('"organisation":"Works Department"');
    expect(getFitMonthSpendUsd()).toBeGreaterThan(0);
  });

  it('moves low scorers to Review, but never a tender the operator has acted on', async () => {
    addTender('fit-good', 'Teacher training score 60');
    addTender('fit-low', 'Teacher training score 59');
    addTender('fit-seen', 'Teacher training score 5', { viewed: 1 });
    addTender('fit-noted', 'Teacher training score 5', { status_notes: 'call them' });
    addTender('fit-tracked', 'Teacher training score 5', { pipeline_status: 'Under Review' });
    addTender('fit-manual', 'Teacher training score 5', { portal_id: 'manual' });

    const report = await runTenderFitCheck({ force: true });
    expect(report).toMatchObject({ checked: 4, movedToReview: 1, broughtBack: 0, error: null });
    expect(tenderRow('fit-low')).toMatchObject({ fit_review: 1, fit_score: 59, fit_sector: 'Education' });
    expect(tenderRow('fit-good').fit_review).toBe(0);
    expect(tenderRow('fit-seen')).toMatchObject({ fit_review: 0, fit_score: 5 });
    expect(tenderRow('fit-noted').fit_review).toBe(0);
    expect(tenderRow('fit-tracked').fit_score).toBeNull();
    expect(tenderRow('fit-manual').fit_score).toBeNull();
    expect(getFitLastRun()).toMatchObject({ checked: 4, movedToReview: 1 });

    // Scores are kept: nothing is asked twice until a re-check.
    await runTenderFitCheck({ force: true });
    expect(sent).toHaveLength(1);
    expect(resetFitChecks()).toBe(4);
  });

  it('tells open screens to reload only when tenders moved (AI-4)', async () => {
    const scanState = { refreshLiveDocQueueStatus: vi.fn() };
    addTender('fit-stays', 'Teacher training score 90');
    await runTenderFitCheck({ force: true, scanState });
    expect(scanState.refreshLiveDocQueueStatus).not.toHaveBeenCalled();

    addTender('fit-moves', 'Teacher training score 10');
    expect((await runTenderFitCheck({ force: true, scanState })).movedToReview).toBe(1);
    expect(scanState.refreshLiveDocQueueStatus).toHaveBeenCalledTimes(1);
    expect(scanState.refreshLiveDocQueueStatus).toHaveBeenCalledWith({ documentsUpdated: true });

    addListing('fit-f-back', 'Student assessment score 85');
    expect((await runTenderFitCheck({ force: true, scanState })).broughtBack).toBe(1);
    expect(scanState.refreshLiveDocQueueStatus).toHaveBeenCalledTimes(2);
  });

  it('keeps a tender from a buyer-only group in the Inbox whatever the score', async () => {
    saveDomainTrack(
      { name: 'Priority organisations', positive_keywords: [], negative_keywords: [], buyer_keywords: ['PEF'] },
      { rescore: false }
    );
    addTender('fit-buyer', 'Office chairs score 0', { domain_tracks: '["Priority organisations"]' });
    await runTenderFitCheck({ force: true });
    expect(tenderRow('fit-buyer')).toMatchObject({ fit_review: 0, fit_score: 0 });
  });

  it('brings good filtered-out listings back and protects them from the keyword cleanup', async () => {
    addListing('fit-f-inbox', 'Student assessment score 85');
    addListing('fit-f-review', 'Student assessment score 45');
    addListing('fit-f-out', 'Buy vehicles score 10');
    addListing('fit-f-closed', 'Student assessment score 90', '2020-01-01T09:00:00.000Z');
    addListing('fit-f-deleted', 'Student assessment score 90');
    db.prepare("INSERT INTO deleted_tenders (id, canonical_id, reason) VALUES (?, ?, 'user')").run(
      'fit-f-deleted',
      'fit-f-deleted'
    );

    const report = await runTenderFitCheck({ force: true });
    expect(report).toMatchObject({ checked: 3, broughtBack: 2 });
    expect(tenderRow('fit-f-inbox')).toMatchObject({ fit_review: 0, fit_rescued: 1, ingestion_status: 'ready' });
    expect(tenderRow('fit-f-review')).toMatchObject({ fit_review: 1, fit_rescued: 1 });
    expect(getTenderById('fit-f-out')).toBeNull();
    expect(getTenderById('fit-f-closed')).toBeNull();
    expect(getTenderById('fit-f-deleted')).toBeNull();
    expect(
      db
        .prepare('SELECT fit_score FROM filtered_listing_fit WHERE listing_id = ? AND profile_id = active_profile()')
        .get('fit-f-out')
    ).toEqual({ fit_score: 10 });

    expect(deleteTenders(['fit-f-inbox'], 'no-track-match').keptIds).toEqual(['fit-f-inbox']);
    expect(getTenderById('fit-f-inbox')).not.toBeNull();

    // Scored again, a tender the check brought back follows the same Inbox line as a keyword match.
    resetFitChecks();
    db.prepare("UPDATE tenders SET title = 'Student assessment score 30' WHERE id = 'fit-f-inbox'").run();
    await runTenderFitCheck({ force: true });
    expect(tenderRow('fit-f-inbox')).toMatchObject({ fit_review: 1, fit_rescued: 1, fit_score: 30 });
  });

  it('moves nothing when the reply is unreadable, and backs off before asking again', async () => {
    addTender('fit-a', 'Teacher training score 5');
    setTextAiFetchForTests(async () => new Response('{"choices":[{"message":{"content":"sorry"}}]}', { status: 200 }));
    const offPeak = Date.parse('2026-12-07T14:00:00Z');
    const report = await runTenderFitCheck({ nowMs: offPeak });
    expect(report.error).toBe('The AI reply could not be read.');
    expect(tenderRow('fit-a')).toMatchObject({ fit_review: 0, fit_score: null });
    expect((await runTenderFitCheck({ nowMs: offPeak + 60_000 })).skipped).toBe('backing_off');
    expect(countAwaitingFit()).toBe(1);
  });

  describe('an unreadable reply (F2-24)', () => {
    const cutOff = () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"results":[{"n":1,"fit":9' } }] }), {
        status: 200
      });
    const answerEach = (body: SentBody) =>
      body.messages[body.messages.length - 1].content
        .split('\n')
        .filter(line => line.startsWith('{"n":'))
        .map(line => (JSON.parse(line) as { n: number }).n)
        .map(n => ({ n, fit: 90, why: 'test', sector: 'Education', work: 'Training' }));
    const answered = (body: SentBody) =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ results: answerEach(body) }) } }],
          usage: { prompt_tokens: 1000, completion_tokens: 100 }
        }),
        { status: 200 }
      );
    /** The fake AI: `unreadable(callNumber)` decides which calls come back cut off. */
    function replyWith(unreadable: (call: number, items: number) => boolean) {
      setTextAiFetchForTests(async (_url, init) => {
        const body = JSON.parse(String(init.body)) as SentBody;
        sent.push(body);
        return unreadable(sent.length, answerEach(body).length) ? cutOff() : answered(body);
      });
    }
    const addMany = (count: number) => {
      for (let i = 0; i < count; i++) addTender(`fit-u${String(i).padStart(2, '0')}`, `Teacher training ${i}`);
    };
    const offPeak = Date.parse('2026-12-07T14:00:00Z');

    it('asks again once in smaller pieces and keeps going, without pausing the check', async () => {
      addMany(6);
      replyWith(call => call === 1); // only the whole batch comes back cut off
      const report = await runTenderFitCheck({ nowMs: offPeak });
      expect(report).toMatchObject({ checked: 6, error: null });
      expect(sent.map(body => answerEach(body).length)).toEqual([6, 3, 3]);
      expect(countAwaitingFit()).toBe(0);
      expect((await runTenderFitCheck({ nowMs: offPeak + 60_000 })).skipped).toBeUndefined();
    });

    it('leaves a piece that stays unreadable for a later run, and scores the rest', async () => {
      addMany(6);
      replyWith((call, items) => call === 1 || (call === 3 && items === 3)); // the second piece stays cut off
      const report = await runTenderFitCheck({ nowMs: offPeak });
      expect(report).toMatchObject({ checked: 3, error: null });
      expect(countAwaitingFit()).toBe(3);
    });

    it('skips a whole unreadable batch and carries on with the next one', async () => {
      addMany(30); // a batch of 25, then 5
      replyWith(call => call <= 5); // the first batch and its four smaller pieces
      const report = await runTenderFitCheck({ nowMs: offPeak });
      expect(report).toMatchObject({ checked: 5, error: null });
      expect(countAwaitingFit()).toBe(25);
      expect((await runTenderFitCheck({ nowMs: offPeak + 60_000 })).skipped).toBeUndefined();
    });

    it('backs off only when two batches in a row cannot be read at all', async () => {
      addMany(30);
      replyWith(() => true);
      const report = await runTenderFitCheck({ nowMs: offPeak });
      expect(report).toMatchObject({ checked: 0, error: 'The AI reply could not be read.' });
      expect(sent).toHaveLength(1 + 4 + 1 + 2); // batch of 25 and four pieces, batch of 5 and two pieces
      expect(countAwaitingFit()).toBe(30);
      expect((await runTenderFitCheck({ nowMs: offPeak + 60_000 })).skipped).toBe('backing_off');
    });

    it('logs the raw reply so the cause can be found', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      addMany(1);
      replyWith(() => true);
      await runTenderFitCheck({ nowMs: offPeak });
      expect(warn.mock.calls.some(call => String(call[0]).includes('[TenderFit] Unreadable reply'))).toBe(true);
      warn.mockRestore();
    });
  });

  it('asks about an unanswered tender again only on a later run', async () => {
    addTender('fit-a', 'Teacher training score 5');
    addTender('fit-b', 'Skipped tender');
    answerByTitle((n, title) => (title.startsWith('Skipped') ? null : { n, fit: 90 }));
    expect((await runTenderFitCheck({ force: true })).checked).toBe(1);
    expect(sent).toHaveLength(1);
    expect(countAwaitingFit()).toBe(1);
  });

  it('takes examples from the Pipeline and the latest decisions, not bulk or undone ones', () => {
    const decide = (title: string, decision: string, at: string, source = 'detail', undone: string | null = null) =>
      db
        .prepare(
          `INSERT INTO triage_decisions (id, tender_id, title, decision, new_status, source, decided_at, undone_at)
           VALUES (?, ?, ?, ?, 'x', ?, ?, ?)`
        )
        .run(`${title}-${decision}-${at}`, title, title, decision, source, at, undone);
    for (const status of ['Under Review', 'Planned', 'Preparing Bid', 'Submitted', 'Won', 'Lost', 'Watching']) {
      addTender(`fit-${status}`, `Stage ${status}`, { pipeline_status: status });
    }
    decide('Tracked once', 'track', '2026-12-01 10:00:00');
    decide('Moved to Inbox', 'keep', '2026-12-02 10:00:00');
    decide('Changed my mind', 'track', '2026-12-01 10:00:00');
    decide('Changed my mind', 'pass', '2026-12-03 10:00:00');
    decide('Passed one', 'pass', '2026-12-02 10:00:00');
    decide('Bulk cleared', 'pass', '2026-12-02 10:00:00', 'bulk');
    decide('Undone pass', 'pass', '2026-12-02 10:00:00', 'detail', '2026-12-02 10:00:05');

    const { pursued, passed } = getFitExamples();
    expect([...pursued].sort()).toEqual(
      [
        'Moved to Inbox',
        'Stage Lost',
        'Stage Planned',
        'Stage Preparing Bid',
        'Stage Submitted',
        'Stage Under Review',
        'Stage Won',
        'Tracked once'
      ].sort()
    );
    expect(passed).toEqual(['Changed my mind', 'Passed one']);
    expect(getFitExamples(2).pursued).toHaveLength(2);
  });

  it('sends the names of own bid folders while folder sync is on', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-root-'));
    try {
      fs.mkdirSync(path.join(root, 'Applied', 'NAVTTC IC'), { recursive: true });
      setAppSetting('bid_folders_root', root);
      addTender('fit-a', 'Teacher training score 80');
      await runTenderFitCheck({ force: true });
      expect(sent[0].messages[1].content).not.toContain('NAVTTC IC');

      setAppSetting('bid_folders_enabled', 'true');
      resetFitChecks();
      await runTenderFitCheck({ force: true });
      expect(sent[1].messages[1].content).toContain('TENDERS WE RECENTLY PURSUED:\n- NAVTTC IC');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('has no monthly budget: spend never stops the check', async () => {
    addTender('fit-a', 'Teacher training score 5');
    recordAiUsage({
      toolId: 'tender_fit',
      provider: 'openai',
      model: 'deepseek-flash',
      promptTokens: 100_000_000,
      cacheHitTokens: 0,
      cacheMissTokens: 100_000_000,
      completionTokens: 0
    });
    expect(getFitMonthSpendUsd()).toBeGreaterThan(3);
    // Only the fit check's own budget is gone; the general daily ceiling (D5-2) is switched off for this check.
    setAiDailySpendCapUsd(0);
    try {
      expect((await runTenderFitCheck({ force: true })).checked).toBe(1);
    } finally {
      setAiDailySpendCapUsd(null);
    }
  });

  it('reads extracted_text/summary_scope and invalidates generic unknown-scope fit verdicts', () => {
    addTender('fit-generic', 'E Tender Notice', {
      description: '',
      extracted_text: 'BID DOCUMENT Hiring of Transport Services for Students 2026-2028',
      structured_summary: JSON.stringify({ scope: 'Hiring of student transport services.', source: 'documents' })
    });
    const awaiting = getTendersAwaitingFit(10).find(t => t.id === 'fit-generic');
    expect(awaiting?.extracted_text).toContain('Hiring of Transport Services');
    expect(awaiting?.summary_scope).toBe('Hiring of student transport services.');

    saveTenderFit(
      'fit-generic',
      {
        score: 40,
        reason: "Title is generic; a boys' school issuer but work scope unknown.",
        sector: 'Education',
        workType: 'Other'
      },
      true
    );
    expect(invalidateGenericFitScore('fit-generic')).toBe(true);
    expect(getTenderById('fit-generic')?.fit_checked_at).toBeNull();

    addTender('fit-clear-2', 'Hiring of Training Service Providers', {
      fit_score: 85,
      fit_reason: 'Matches TVET training work.',
      fit_checked_at: '2026-12-15 08:00:00'
    });
    expect(invalidateGenericFitScore('fit-clear-2')).toBe(false);
    expect(getTenderById('fit-clear-2')?.fit_checked_at).toBe('2026-12-15 08:00:00');
  });
});
