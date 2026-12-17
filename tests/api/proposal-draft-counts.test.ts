import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { createProposalDraft, db, initDatabase } from '../../src/server/db/index.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';

describe('GET /api/proposals/draft-counts (S-1)', () => {
  const app = createApp(createRuntimeContext());

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM proposal_drafts').run();
    db.prepare("DELETE FROM tenders WHERE id LIKE 'studio-count-%'").run();
    for (const id of ['studio-count-a', 'studio-count-b']) {
      db.prepare(
        "INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status) VALUES (?, ?, ?, 'Works Dept', 'sppra', 'SPPRA', 'https://x.pk/t', 'Planned')"
      ).run(id, id, `Tender ${id}`);
    }
  });

  it('returns the number of saved drafts per tender, and is not read as a tender id', async () => {
    const draft = (tender_id: string, version: number) =>
      createProposalDraft({ tender_id, pack_type: 'pack1_gonogo', title: 'Pack', version, content_markdown: '# Pack' });
    draft('studio-count-a', 1);
    draft('studio-count-a', 2);
    draft('studio-count-b', 1);

    const res = await request(app).get('/api/proposals/draft-counts');
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ 'studio-count-a': 2, 'studio-count-b': 1 });
  });

  it('returns an empty map when there are no drafts', async () => {
    const res = await request(app).get('/api/proposals/draft-counts');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ counts: {} });
  });
});
