import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { cleanSupportDetail } from '../../src/server/services/supportDesk.js';
import { createRuntimeContext } from '../../src/server/runtime/context.js';

const PREFIX = 'support-';

function insertTender(
  n: number,
  over: { portal?: string; state?: string; status?: string; closing?: string; detail?: string | null } = {}
) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, reference_no, direct_url,
       closing_date, pipeline_status, ingestion_status, cached_dossiers, doc_fetch_status, doc_state,
       doc_state_detail, doc_state_at)
     VALUES (?, ?, ?, ?, ?, 'Works Dept', ?, 'https://example.com/t', ?, ?, 'ready', '[]', 'failed', ?, ?,
       '2026-12-18T06:00:00.000Z')`
  ).run(
    `${PREFIX}${n}`,
    `${PREFIX}${n}`,
    over.portal ?? 'sppra',
    over.portal === 'kppra' ? 'KPPRA' : 'SPPRA',
    `Road works ${n}`,
    `REF-${n}`,
    over.closing ?? '2099-01-15T09:00:00.000Z',
    over.status ?? 'New Opportunity',
    over.state ?? 'failed',
    over.detail === undefined ? 'HTTP 500 from the portal' : over.detail
  );
}

describe('Support Desk routes (DR-6)', () => {
  const app = createApp(createRuntimeContext());

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders WHERE id LIKE ?').run(`${PREFIX}%`);
    db.prepare(
      "UPDATE tenders SET doc_state = 'downloaded' WHERE doc_state IN ('failed','portal_blocked','needs_sign_in')"
    ).run();
    db.prepare("DELETE FROM app_settings WHERE key = 'support_desk_contact'").run();
  });

  it('groups open problems by portal, most affected first, and leaves out what the app is still handling', async () => {
    insertTender(1);
    insertTender(2, { state: 'portal_blocked' });
    insertTender(3, { portal: 'kppra', state: 'needs_sign_in' });
    insertTender(4, { state: 'retrying' });
    insertTender(5, { status: 'Passed' });
    insertTender(6, { closing: '2020-01-01T00:00:00.000Z' });
    insertTender(7, { state: 'downloaded' });

    const res = await request(app).get('/api/system/support-desk');
    expect(res.status).toBe(200);
    expect(res.body.contact).toBe('');
    expect(res.body.problems.map((p: { portalId: string; total: number }) => [p.portalId, p.total])).toEqual([
      ['sppra', 2],
      ['kppra', 1]
    ]);
    expect(res.body.problems[0].items[0]).toMatchObject({
      tenderId: `${PREFIX}1`,
      reference: 'REF-1',
      state: 'failed',
      detail: 'HTTP 500 from the portal',
      since: '2026-12-18T06:00:00.000Z'
    });
  });

  it('lists at most ten tenders per portal but counts them all', async () => {
    for (let i = 1; i <= 12; i++) insertTender(i);
    const res = await request(app).get('/api/system/support-desk');
    expect(res.body.problems[0]).toMatchObject({ portalId: 'sppra', total: 12 });
    expect(res.body.problems[0].items).toHaveLength(10);
  });

  it('keeps secrets and web-address queries out of the error text', () => {
    expect(cleanSupportDetail('GET https://portal.pk/file.pdf?sig=abc123&token=xyz failed')).toBe(
      'GET https://portal.pk/file.pdf failed'
    );
    expect(cleanSupportDetail('401 Authorization: Bearer abc.def')).toBe('401 Authorization [hidden]');
    expect(cleanSupportDetail('password=hunter2 rejected')).toBe('password [hidden] rejected');
    expect(cleanSupportDetail(`a\u0000b\n${'x'.repeat(400)}`).length).toBeLessThanOrEqual(200);
    expect(cleanSupportDetail(null)).toBe('');
  });

  it('saves, returns and clears the Support Desk contact', async () => {
    const put = await request(app).put('/api/system/support-desk').send({ contact: '  Hira, 0300 1234567  ' });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ success: true, contact: 'Hira, 0300 1234567' });
    expect((await request(app).get('/api/system/support-desk')).body.contact).toBe('Hira, 0300 1234567');

    expect((await request(app).put('/api/system/support-desk').send({ contact: '' })).body.contact).toBe('');
    expect((await request(app).get('/api/system/support-desk')).body.contact).toBe('');
    expect((await request(app).put('/api/system/support-desk').send({})).status).toBe(400);
    expect(
      (
        await request(app)
          .put('/api/system/support-desk')
          .send({ contact: 'x'.repeat(301) })
      ).status
    ).toBe(400);
  });
});
