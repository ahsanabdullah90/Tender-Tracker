import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({
  corpus: null as { fingerprint: string; text: string } | null,
  replies: [] as string[],
  calls: 0
}));

vi.mock('../../src/server/services/tenderChatCorpus.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/services/tenderChatCorpus.js')>()),
  ensureTenderChatCorpus: vi.fn(async () => ai.corpus)
}));
vi.mock('../../src/server/services/ingestBudget.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/services/ingestBudget.js')>()),
  tryStartAiTextCall: vi.fn(() => true)
}));
vi.mock('../../src/server/services/textAiClient.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/services/textAiClient.js')>()),
  callTextAiCompletionDetailed: vi.fn(async () => {
    ai.calls++;
    const text = ai.replies.shift();
    return text ? { text, model: 'claude-test', usage: null } : null;
  })
}));

import { createApp } from '../../server.js';
import {
  db,
  initDatabase,
  listTenderRequirements,
  setTenderBidTeam,
  upsertCompany,
  upsertKnowledgeCard
} from '../../src/server/db/index.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';

const TENDER = 'tender-requirements-1';

const AI_ANSWER = JSON.stringify({
  requirements: [
    {
      text: 'Valid NTN registration certificate',
      kind: 'requirement',
      category: 'eligibility',
      citation: '[RFP.pdf p.4]'
    },
    {
      text: 'Technical approach and methodology',
      kind: 'criterion',
      category: 'technical',
      points: 40,
      citation: '[RFP.pdf p.9]'
    },
    { text: 'Submit three printed copies', kind: 'requirement', category: 'submission', citation: '[RFP.pdf p.11]' }
  ]
});

describe('Compliance matrix routes (S1)', () => {
  const app = createApp(createRuntimeContext());
  let companyId = '';

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tender_requirements').run();
    db.prepare('DELETE FROM tender_requirement_runs').run();
    db.prepare('DELETE FROM proposal_drafts').run();
    db.prepare('DELETE FROM tender_bid_teams').run();
    db.prepare('DELETE FROM knowledge_cards').run();
    db.prepare('DELETE FROM companies').run();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES (?, ?, 'REF-R-1', 'Requirements tender', 'HED KP', 'kppra', 'KPPRA', 'https://example.com/r', 'Planned')`
    ).run(TENDER, TENDER);
    companyId = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' }).id;
    ai.corpus = {
      fingerprint: 'fp-1',
      text: '[RFP.pdf p.4]\nThe bidder shall hold a valid NTN registration.\n\n[RFP.pdf p.9]\nEvaluation criteria: technical approach 40 marks.'
    };
    ai.replies = [AI_ANSWER];
    ai.calls = 0;
  });

  it('answers 404 for an unknown tender and 422 when there is no document text', async () => {
    expect((await request(app).get('/api/compliance/tender/missing')).status).toBe(404);
    ai.corpus = null;
    const res = await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    expect(res.status).toBe(422);
  });

  it('reads the RFP once, caches it per document set, and re-reads only when forced', async () => {
    const first = await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    expect(first.status).toBe(200);
    expect(first.body.rows).toHaveLength(3);
    expect(first.body.rows[1]).toMatchObject({ kind: 'criterion', points: 40, source: 'RFP.pdf p.9' });
    expect(first.body.model).toBe('claude-test');
    expect(ai.calls).toBe(1);

    await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    expect(ai.calls).toBe(1);

    ai.replies = [AI_ANSWER];
    await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({ force: true });
    expect(ai.calls).toBe(2);
  });

  it('does not cache a reading that lost a part, and reads again on the next click', async () => {
    const page = (n: number) => `[RFP.pdf p.${n}]\n${'The bidder shall comply with the requirement. '.repeat(100)}`;
    ai.corpus = { fingerprint: 'fp-big', text: Array.from({ length: 15 }, (_, i) => page(i + 1)).join('\n\n') };
    // The first part is read; the second call fails (no reply).
    ai.replies = [AI_ANSWER];
    const first = await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    expect(first.status).toBe(200);
    expect(first.body.reading.complete).toBe(false);
    expect(first.body.reading.parts_read).toBeLessThan(first.body.reading.parts_total);
    expect(first.body.reading.pages_total).toBe(15);
    const callsAfterFirst = ai.calls;

    // Not cached: a normal read asks the AI again and, with every part answered, completes.
    ai.replies = [AI_ANSWER, AI_ANSWER, AI_ANSWER];
    const second = await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    expect(ai.calls).toBeGreaterThan(callsAfterFirst);
    expect(second.body.reading.complete).toBe(true);

    // Complete and unchanged: now it is cached.
    const callsAfterSecond = ai.calls;
    await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    expect(ai.calls).toBe(callsAfterSecond);
  });
  it('keeps every old line when a later answer is cut off, and does not cache that reading', async () => {
    const page = (n: number) => `[RFP.pdf p.${n}]\n${'The bidder shall comply with the requirement. '.repeat(100)}`;
    ai.corpus = { fingerprint: 'fp-cut', text: Array.from({ length: 15 }, (_, i) => page(i + 1)).join('\n\n') };
    ai.replies = [AI_ANSWER, AI_ANSWER, AI_ANSWER];
    const first = await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    expect(first.body.reading.complete).toBe(true);
    const lines = first.body.rows.length;

    // Every answer stops half way: nothing can be read, so nothing is replaced.
    const cut = AI_ANSWER.slice(0, AI_ANSWER.length / 2);
    ai.replies = [cut, cut, cut];
    await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({ force: true }).expect(422);
    expect(listTenderRequirements(TENDER)).toHaveLength(lines);

    // One good part and the rest cut off: incomplete, shown as such, and the old lines stay.
    const one = JSON.stringify({
      requirements: [{ text: 'Valid NTN registration certificate', citation: '[RFP.pdf p.4]' }]
    });
    ai.replies = [one, cut, cut];
    const second = await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({ force: true });
    expect(second.body.reading).toMatchObject({ complete: false, parts_read: 1 });
    expect(second.body.rows).toHaveLength(lines);
  });
  it('keeps the operator status and hand-added lines when the RFP is read again', async () => {
    await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    const rows = listTenderRequirements(TENDER);
    await request(app)
      .patch(`/api/compliance/requirements/${rows[2].id}`)
      .send({ status_override: 'covered', note: 'Posted' });
    const added = await request(app)
      .post(`/api/compliance/tender/${TENDER}/requirements`)
      .send({ text: 'Site visit before bidding', category: 'other' });
    expect(added.status).toBe(201);

    ai.replies = [AI_ANSWER];
    const again = await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({ force: true });
    const byText = new Map(
      (again.body.rows as Array<{ text: string; status: string; note: string }>).map(r => [r.text, r])
    );
    expect(byText.get('Submit three printed copies')).toMatchObject({ status: 'covered', note: 'Posted' });
    expect(byText.has('Site visit before bidding')).toBe(true);
  });

  it('edits and deletes a line, and rejects a bad status', async () => {
    await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    const [first] = listTenderRequirements(TENDER);
    const bad = await request(app).patch(`/api/compliance/requirements/${first.id}`).send({ status_override: 'maybe' });
    expect(bad.status).toBe(400);
    const ok = await request(app)
      .patch(`/api/compliance/requirements/${first.id}`)
      .send({ status_override: 'partial' });
    expect(ok.body.rows[0].status).toBe('partial');
    const cleared = await request(app)
      .patch(`/api/compliance/requirements/${first.id}`)
      .send({ status_override: null });
    expect(cleared.body.rows[0].status_override).toBeNull();
    const removed = await request(app).delete(`/api/compliance/requirements/${first.id}`);
    expect(removed.body.rows).toHaveLength(2);
    expect((await request(app).delete('/api/compliance/requirements/nope')).status).toBe(404);
    expect((await request(app).patch('/api/compliance/requirements/nope').send({})).status).toBe(404);
  });

  it('matches the Vault and the latest draft, using only the bid team firms', async () => {
    setTenderBidTeam(TENDER, [{ company_id: companyId, role: 'lead' }]);
    upsertKnowledgeCard({
      company_id: companyId,
      card_type: 'statutory_proof',
      title: 'NTN Certificate',
      verified: 1,
      fields: {}
    } as Parameters<typeof upsertKnowledgeCard>[0]);
    db.prepare(
      `INSERT INTO proposal_drafts (id, tender_id, pack_type, title, version, status, content_markdown)
       VALUES ('d1', ?, 'pack3_technical', 'Technical', 1, 'draft', ?)`
    ).run(
      TENDER,
      '## Technical approach and methodology\nOur approach and methodology covers survey, design and review.'
    );
    await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});

    const matrix = (await request(app).get(`/api/compliance/tender/${TENDER}`)).body;
    expect(matrix.has_draft).toBe(true);
    const [ntn, approach, copies] = matrix.rows;
    // Eligibility lines are never computed as Covered, even with a verified card (S1-3).
    expect(ntn).toMatchObject({ status: 'partial', status_override: null });
    expect(ntn.evidence[0].label).toBe('NTN Certificate');
    expect(approach).toMatchObject({ status: 'covered', section: 'Technical approach and methodology' });
    expect(copies.status).toBe('missing');
    expect(matrix.summary).toEqual({ covered: 1, partial: 1, missing: 1, total: 3 });
    expect(matrix.reading).toMatchObject({ complete: true, parts_read: 1, parts_total: 1, pages_total: 2 });
  });

  it('exports an Excel file and refuses when there is nothing to export', async () => {
    const empty = await request(app).post(`/api/compliance/tender/${TENDER}/export`);
    expect(empty.status).toBe(400);
    await request(app).post(`/api/compliance/tender/${TENDER}/extract`).send({});
    const res = await request(app)
      .post(`/api/compliance/tender/${TENDER}/export`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('Compliance Matrix');
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect((res.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect(res.headers['x-saved-to']).toBe('');
  });
});
