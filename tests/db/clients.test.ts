import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  db,
  initDatabase,
  listClients,
  listFoundViaPrompts,
  saveFoundVia,
  seedClients,
  setClientQuietDays,
  updateClient
} from '../../src/server/db/index.js';
import { daysFromNow } from '../setup/dates.js';

const PREFIX = 't-clients-';

function addTender(id: string, org: string, portalId: string, status: string, ageDays = 1) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, created_at)
     VALUES (?, ?, ?, 'Portal', 'Supply of equipment', ?, 'https://example.com/t', '2099-01-15T09:00:00.000Z',
       'New Opportunity', 'ready', ?)`
  ).run(`${PREFIX}${id}`, `${PREFIX}${id}`, portalId, org, daysFromNow(-ageDays, 5));
  db.prepare('UPDATE tenders_ps SET pipeline_status = ? WHERE id = ?').run(status, `${PREFIX}${id}`);
}

function addDecision(tenderId: string, decision: string, previous: string, next: string) {
  db.prepare(
    `INSERT INTO triage_decisions (id, tender_id, decision, previous_status, new_status, profile_id)
     VALUES (?, ?, ?, ?, ?, active_profile())`
  ).run(`d-${PREFIX}${tenderId}`, `${PREFIX}${tenderId}`, decision, previous, next);
}

describe('client list (EX-4a)', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM client_sources').run();
    db.prepare('DELETE FROM clients').run();
    db.prepare('DELETE FROM tender_found_via').run();
    db.prepare(`DELETE FROM triage_decisions WHERE id LIKE 'd-${PREFIX}%'`).run();
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM app_settings WHERE key LIKE 'client_quiet_days%'`).run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    addTender('1', 'The Higher Education Commission (HEC)', 'worldbank', 'Under Review');
    addTender('2', 'Higher Education Commission', 'mofept', 'New Opportunity');
    addTender('3', 'Quiet Org', 'pseb', 'Submitted', 100);
    addTender('4', 'Never Tracked Org', 'pseb', 'New Opportunity');
    addTender('5', 'Dropped Org', 'pseb', 'Passed');
    addDecision('5', 'pass', 'Under Review', 'Passed');
    addTender('6', 'Tracked Then Undone Org', 'pseb', 'New Opportunity');
    addDecision('6', 'track', 'New Opportunity', 'Under Review');
    db.prepare(`UPDATE triage_decisions SET undone_at = CURRENT_TIMESTAMP WHERE id = 'd-${PREFIX}6'`).run();
  });
  afterEach(cleanup);

  it('lists every client that was ever tracked or dropped after tracking, once per name, and no others', () => {
    expect(seedClients()).toBe(3);
    expect(seedClients()).toBe(0);
    const clients = listClients();
    expect(clients.map(c => c.name).sort()).toEqual(
      ['Dropped Org', 'Quiet Org', 'The Higher Education Commission (HEC)'].sort()
    );
    const hec = clients.find(c => c.name.includes('Higher Education'))!;
    expect(hec.tenderCount).toBe(2); // the two spellings are one client
  });

  it('pre-fills unconfirmed portal sources from where the client`s tenders were found', () => {
    seedClients();
    const hec = listClients().find(c => c.name.includes('Higher Education'))!;
    expect(hec.coverage).toBe('suggested');
    expect(hec.sources.map(s => `${s.portal_id}:${s.confirmed}`).sort()).toEqual(['mofept:false', 'worldbank:false']);
  });

  it('the operator confirms or edits the sources, and a confirmed client is covered', () => {
    seedClients();
    const hec = listClients().find(c => c.name.includes('Higher Education'))!;
    expect(updateClient(hec.id, { newspaperOnly: false, sources: [{ kind: 'portal', portal_id: 'worldbank' }] })).toBe(
      true
    );
    seedClients(); // a reviewed client is not given suggestions again
    const after = listClients().find(c => c.id === hec.id)!;
    expect(after.coverage).toBe('covered');
    expect(after.sources.map(s => s.portal_id)).toEqual(['worldbank']);
    expect(after.sources[0].confirmed).toBe(true);
    expect(updateClient(999999, { newspaperOnly: true, sources: [] })).toBe(false);
  });

  it('flags a client with a source and no listing for the quiet-days setting, but not a newspaper-only one', () => {
    seedClients();
    const quiet = listClients().find(c => c.name === 'Quiet Org')!;
    const dropped = listClients().find(c => c.name === 'Dropped Org')!;
    updateClient(quiet.id, { newspaperOnly: false, sources: [{ kind: 'portal', portal_id: 'pseb' }] });
    updateClient(dropped.id, { newspaperOnly: true, sources: [] });
    db.prepare(`UPDATE tenders SET created_at = ? WHERE organization = 'Dropped Org'`).run(daysFromNow(-200, 5));

    expect(listClients().find(c => c.id === quiet.id)!.quiet).toBe(true); // 100 days, default 60
    expect(listClients().find(c => c.id === dropped.id)!.quiet).toBe(false); // newspaper only: nothing to watch
    expect(setClientQuietDays(120)).toBe(120);
    expect(listClients().find(c => c.id === quiet.id)!.quiet).toBe(false);
    expect(setClientQuietDays(1)).toBe(7); // clamped
  });

  it('asks "where did you find it?" for tracked tenders whose client has no source, and stops once answered', () => {
    seedClients();
    const prompts = listFoundViaPrompts();
    expect(prompts.map(p => p.tender_id).sort()).toEqual([`${PREFIX}1`, `${PREFIX}3`]);

    expect(saveFoundVia(`${PREFIX}3`, { answer: 'own_site', url: 'https://quiet.example.org' })).toBe(true);
    const quiet = listClients().find(c => c.name === 'Quiet Org')!;
    expect(quiet.coverage).toBe('covered');
    expect(quiet.sources.find(s => s.kind === 'own_site')).toMatchObject({
      url: 'https://quiet.example.org',
      confirmed: true
    });

    expect(saveFoundVia(`${PREFIX}1`, { answer: 'newspaper' })).toBe(true);
    expect(listClients().find(c => c.name.includes('Higher Education'))!.newspaperOnly).toBe(true); // no confirmed source yet, so the answer marks it
    expect(listFoundViaPrompts()).toEqual([]);
    expect(saveFoundVia('missing-tender', { answer: 'other' })).toBe(false);
  });

  it('a tender added by hand teaches the list: a portal answer adds a confirmed source, newspaper marks the client', () => {
    addTender('7', 'Hand Added Org', 'manual', 'New Opportunity');
    expect(saveFoundVia(`${PREFIX}7`, { answer: 'newspaper' })).toBe(true);
    const hand = listClients().find(c => c.name === 'Hand Added Org')!;
    expect(hand).toMatchObject({ newspaperOnly: true, coverage: 'covered', quiet: false });

    addTender('8', 'Portal Org', 'manual', 'New Opportunity');
    saveFoundVia(`${PREFIX}8`, { answer: 'portal', portalId: 'worldbank' });
    saveFoundVia(`${PREFIX}8`, { answer: 'portal', portalId: 'worldbank' }); // answering twice is harmless
    const portal = listClients().find(c => c.name === 'Portal Org')!;
    expect(portal.sources).toMatchObject([{ portal_id: 'worldbank', confirmed: true }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM tender_found_via').get()).toEqual({ n: 2 });
  });

  it('API: lists clients with a summary, saves sources, answers prompts and sets the quiet days', async () => {
    const app = createApp();
    const first = await request(app).get('/api/clients');
    expect(first.status).toBe(200);
    expect(first.body.summary).toEqual({ total: 3, covered: 0, quiet: 0 });
    expect(first.body.quietDays).toBe(60);
    expect(first.body.prompts.length).toBe(2);

    const hec = first.body.clients.find((c: { name: string }) => c.name.includes('Higher Education'));
    const saved = await request(app)
      .put(`/api/clients/${hec.id}`)
      .send({ newspaper_only: false, sources: [{ kind: 'own_site', url: 'https://hec.example.org' }] });
    expect(saved.status).toBe(200);
    expect(saved.body.summary.covered).toBe(1);
    expect((await request(app).put('/api/clients/999999').send({ newspaper_only: true, sources: [] })).status).toBe(
      404
    );
    expect(
      (
        await request(app)
          .put(`/api/clients/${hec.id}`)
          .send({ newspaper_only: false, sources: [{ kind: 'portal', portal_id: 'nope' }] })
      ).status
    ).toBe(400);

    const answered = await request(app)
      .post('/api/clients/found-via')
      .send({ tender_id: `${PREFIX}3`, answer: 'newspaper' });
    expect(answered.status).toBe(200);
    expect(answered.body.prompts).toEqual([]);
    expect(
      (
        await request(app)
          .post('/api/clients/found-via')
          .send({ tender_id: `${PREFIX}3`, answer: 'portal' })
      ).status
    ).toBe(400);
    expect(
      (await request(app).post('/api/clients/found-via').send({ tender_id: 'nope', answer: 'other' })).status
    ).toBe(404);

    const days = await request(app).put('/api/clients/quiet-days').send({ days: 90 });
    expect(days.body).toEqual({ success: true, quietDays: 90 });
  });
});
