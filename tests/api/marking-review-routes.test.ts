import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({ replies: [] as string[], calls: 0, prompts: [] as string[], allowed: true }));

vi.mock('../../src/server/services/ingestBudget.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/services/ingestBudget.js')>()),
  tryStartAiTextCall: vi.fn(() => ai.allowed)
}));
vi.mock('../../src/server/services/textAiClient.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/services/textAiClient.js')>()),
  callTextAiCompletionDetailed: vi.fn(async (opts: { userPrompt: string }) => {
    ai.calls++;
    ai.prompts.push(opts.userPrompt);
    const text = ai.replies.shift();
    return text ? { text, model: 'claude-test', usage: null } : null;
  })
}));

import { createApp } from '../../server.js';
import { addTenderRequirement, db, initDatabase } from '../../src/server/db/index.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';

const TENDER = 'tender-marking-1';

function insertDraft(id: string, pack: string, version: number, body: string) {
  db.prepare(
    `INSERT INTO proposal_drafts (id, tender_id, pack_type, title, version, status, content_markdown)
     VALUES (?, ?, ?, 'Technical', ?, 'draft', ?)`
  ).run(id, TENDER, pack, version, body);
}

describe('Marking-scheme review routes (S2)', () => {
  const app = createApp(createRuntimeContext());
  let criterionIds: string[] = [];

  const answer = () =>
    JSON.stringify({
      scores: [
        { id: criterionIds[0], score: 28, lost: 'No quality plan.', add: 'Add a QA plan.' },
        { id: criterionIds[1], score: 30, lost: '', add: '' }
      ]
    });

  beforeEach(() => {
    initDatabase();
    for (const t of ['proposal_marking_reviews', 'tender_requirements', 'proposal_drafts'])
      db.prepare(`DELETE FROM ${t}`).run();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES (?, ?, 'REF-M-1', 'Marking tender', 'HED KP', 'kppra', 'KPPRA', 'https://example.com/m', 'Planned')`
    ).run(TENDER, TENDER);
    criterionIds = [
      addTenderRequirement(TENDER, { text: 'Technical approach', kind: 'criterion', points: 40 })!.id,
      addTenderRequirement(TENDER, { text: 'Key personnel', kind: 'criterion', points: 30 })!.id
    ];
    addTenderRequirement(TENDER, { text: 'Submit three copies' });
    ai.replies = [answer()];
    ai.calls = 0;
    ai.prompts = [];
    ai.allowed = true;
  });

  it('answers 404 for an unknown tender and explains what is missing before it can run', async () => {
    expect((await request(app).get('/api/marking-review/tender/missing')).status).toBe(404);
    const state = (await request(app).get(`/api/marking-review/tender/${TENDER}`)).body;
    expect(state).toMatchObject({ criteria_count: 2, criteria_marks: 70, has_draft: false, latest: null });
    const noDraft = await request(app).post(`/api/marking-review/tender/${TENDER}/run`).send({});
    expect(noDraft.status).toBe(422);
    expect(noDraft.body.message).toContain('draft');
    db.prepare('DELETE FROM tender_requirements').run();
    insertDraft('d0', 'pack3_technical', 1, '## Approach\nText');
    expect((await request(app).post(`/api/marking-review/tender/${TENDER}/run`).send({})).status).toBe(422);
    expect(ai.calls).toBe(0);
  });

  it('scores the draft, saves it per draft version, and does not score the same input twice', async () => {
    insertDraft('d1', 'pack3_technical', 1, '## Approach\nWe survey, design and review.');
    insertDraft('dfin', 'financial_framework', 1, '| Item | Cost |');
    const first = await request(app).post(`/api/marking-review/tender/${TENDER}/run`).send({});
    expect(first.status).toBe(200);
    expect(first.body.latest).toMatchObject({
      total_score: 58,
      total_max: 70,
      draft_label: 'Technical v1',
      model: 'claude-test'
    });
    expect(first.body.latest.results[0]).toMatchObject({
      score: 28,
      max: 40,
      lost: 'No quality plan.',
      add: 'Add a QA plan.'
    });
    expect(first.body.current).toBe(true);
    expect(ai.prompts[0]).toContain('We survey, design and review.');
    expect(ai.prompts[0]).not.toContain('| Item | Cost |');
    expect(ai.prompts[0]).not.toContain('Submit three copies');

    await request(app).post(`/api/marking-review/tender/${TENDER}/run`).send({});
    expect(ai.calls).toBe(1);

    // A new draft version makes the saved review stale, and the next run keeps the old one as history.
    insertDraft('d2', 'pack3_technical', 2, '## Approach\nWe survey, design, review and run QA.');
    const stale = (await request(app).get(`/api/marking-review/tender/${TENDER}`)).body;
    expect(stale.current).toBe(false);
    ai.replies = [answer()];
    const second = await request(app).post(`/api/marking-review/tender/${TENDER}/run`).send({});
    expect(second.body.latest.draft_label).toBe('Technical v2');
    expect(second.body.history).toHaveLength(1);
    expect(second.body.history[0].draft_label).toBe('Technical v1');
    expect(ai.calls).toBe(2);
  });

  it('re-scores when forced and reports an AI that is off or unreadable', async () => {
    insertDraft('d1', 'pack3_technical', 1, '## Approach\nText');
    await request(app).post(`/api/marking-review/tender/${TENDER}/run`).send({});
    ai.replies = [answer()];
    await request(app).post(`/api/marking-review/tender/${TENDER}/run`).send({ force: true });
    expect(ai.calls).toBe(2);

    ai.allowed = false;
    const off = await request(app).post(`/api/marking-review/tender/${TENDER}/run`).send({ force: true });
    expect(off.status).toBe(422);
    ai.allowed = true;
    ai.replies = [JSON.stringify({ scores: [] })];
    const unreadable = await request(app).post(`/api/marking-review/tender/${TENDER}/run`).send({ force: true });
    expect(unreadable.status).toBe(422);
  });
});
