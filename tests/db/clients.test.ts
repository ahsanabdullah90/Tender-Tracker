import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  confirmSuggestedSources,
  db,
  getSyncSnapshotStats,
  getTenderById,
  initDatabase,
  listClients,
  listFoundViaPrompts,
  mergeDuplicateTenders,
  recordTriageDecision,
  removeClient,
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

/** Changes a stage the way the app does it: the decision is logged from the tender as it was before. */
function changeStage(id: string, next: string) {
  recordTriageDecision(getTenderById(`${PREFIX}${id}`)!, next);
  db.prepare('UPDATE tenders_ps SET pipeline_status = ? WHERE id = ?').run(next, `${PREFIX}${id}`);
}
describe('client list (EX-4a)', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM client_sources').run();
    db.prepare('DELETE FROM clients').run();
    db.prepare('DELETE FROM tender_found_via').run();
    db.prepare(`DELETE FROM triage_decisions WHERE tender_id LIKE '${PREFIX}%'`).run();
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
    addTender('5', 'Dropped Org', 'pseb', 'Under Review');
    changeStage('5', 'Passed');
    addTender('6', 'Tracked Then Undone Org', 'pseb', 'New Opportunity');
    changeStage('6', 'Under Review');
    db.prepare('UPDATE triage_decisions SET undone_at = CURRENT_TIMESTAMP WHERE tender_id = ?').run(`${PREFIX}6`);
    db.prepare('UPDATE tenders_ps SET pipeline_status = ? WHERE id = ?').run('New Opportunity', `${PREFIX}6`); // Undo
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

  it('keeps a client whose tracked tender was deleted, from the decision log', () => {
    addTender('9', 'Deleted Tender Org', 'pseb', 'New Opportunity');
    changeStage('9', 'Under Review');
    db.prepare('DELETE FROM tenders WHERE id = ?').run(`${PREFIX}9`);
    seedClients();
    expect(listClients().map(c => c.name)).toContain('Deleted Tender Org');
  });

  it('a tender typed in by hand does not make a quiet client look active', () => {
    seedClients();
    const quiet = listClients().find(c => c.name === 'Quiet Org')!;
    updateClient(quiet.id, { newspaperOnly: false, sources: [{ kind: 'portal', portal_id: 'pseb' }] });
    addTender('10', 'Quiet Org', 'manual', 'Under Review', 0);
    const after = listClients().find(c => c.id === quiet.id)!;
    expect(after.tenderCount).toBe(2);
    expect(after.quiet).toBe(true);
  });

  it('asks "where did you find it?" only for hand-added tenders and clients with no source at all', () => {
    seedClients();
    expect(listFoundViaPrompts()).toEqual([]); // the scan found these: the app knows where from
    addTender('7', 'Hand Added Org', 'manual', 'Under Review');
    addTender('8', 'The Higher Education Commission (HEC)', 'manual', 'Under Review');
    seedClients();
    expect(
      listFoundViaPrompts()
        .map(p => p.tender_id)
        .sort()
    ).toEqual([`${PREFIX}7`, `${PREFIX}8`]);

    // "Newspaper" about a client the portals already send keeps watching it.
    expect(saveFoundVia(`${PREFIX}8`, { answer: 'newspaper' })).toBe(true);
    expect(listClients().find(c => c.name.includes('Higher Education'))!.newspaperOnly).toBe(false);

    // A client with no source at all is marked, and a later website answer lifts the mark.
    expect(saveFoundVia(`${PREFIX}7`, { answer: 'newspaper' })).toBe(true);
    expect(listClients().find(c => c.name === 'Hand Added Org')).toMatchObject({
      newspaperOnly: true,
      coverage: 'covered',
      quiet: false
    });
    expect(listFoundViaPrompts()).toEqual([]);
    saveFoundVia(`${PREFIX}7`, { answer: 'own_site', url: 'https://hand.example.org' });
    const hand = listClients().find(c => c.name === 'Hand Added Org')!;
    expect(hand.newspaperOnly).toBe(false);
    expect(hand.sources).toMatchObject([{ kind: 'own_site', url: 'https://hand.example.org', confirmed: true }]);
    expect(saveFoundVia('missing-tender', { answer: 'other' })).toBe(false);
  });

  it('a portal answer adds one confirmed source however often it is given', () => {
    addTender('11', 'Portal Org', 'manual', 'New Opportunity');
    saveFoundVia(`${PREFIX}11`, { answer: 'portal', portalId: 'worldbank' });
    saveFoundVia(`${PREFIX}11`, { answer: 'portal', portalId: 'worldbank' });
    const portal = listClients().find(c => c.name === 'Portal Org')!;
    expect(portal.sources).toMatchObject([{ portal_id: 'worldbank', confirmed: true }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM tender_found_via').get()).toEqual({ n: 1 });
  });

  it('confirms all suggested sources at once, and removes a client for good', () => {
    seedClients();
    expect(confirmSuggestedSources()).toBe(3);
    expect(listClients().every(c => c.coverage === 'covered')).toBe(true);
    expect(confirmSuggestedSources()).toBe(0);

    const dropped = listClients().find(c => c.name === 'Dropped Org')!;
    expect(removeClient(dropped.id)).toBe(true);
    expect(removeClient(dropped.id)).toBe(false);
    seedClients();
    expect(listClients().map(c => c.name)).not.toContain('Dropped Org');
  });

  it('counts an operator`s client answer as a local change for OneDrive sync, but not the automatic listing', () => {
    db.prepare(`UPDATE tenders SET updated_at = '2026-01-01 00:00:00' WHERE id LIKE '${PREFIX}%'`).run();
    seedClients();
    const seeded = db.prepare('SELECT MAX(updated_at) AS ts FROM clients').get() as { ts: string | null };
    expect(seeded.ts).toBeNull();
    const before = getSyncSnapshotStats().latestLocalWriteAt;
    db.prepare(`UPDATE clients SET updated_at = '2000-01-01 00:00:00'`).run();
    updateClient(listClients()[0].id, { newspaperOnly: true, sources: [] });
    const touched = db.prepare('SELECT MAX(updated_at) AS ts FROM clients').get() as { ts: string };
    expect(Date.parse(getSyncSnapshotStats().latestLocalWriteAt!)).toBeGreaterThanOrEqual(
      Math.max(Date.parse(`${touched.ts.replace(' ', 'T')}Z`), before ? Date.parse(before) : 0)
    );
  });

  it('lifts a newspaper-only mark when a portal later sends the client`s tender, and suggests that portal', () => {
    seedClients();
    const quiet = listClients().find(c => c.name === 'Quiet Org')!;
    updateClient(quiet.id, { newspaperOnly: true, sources: [] });
    db.prepare('UPDATE clients SET updated_at = ? WHERE id = ?').run(daysFromNow(-10, 5), quiet.id);
    seedClients(); // its old portal tender was there before the mark: the operator's answer stands
    expect(listClients().find(c => c.id === quiet.id)!.newspaperOnly).toBe(true);

    addTender('15', 'Quiet Org', 'pseb', 'New Opportunity');
    seedClients();
    const after = listClients().find(c => c.id === quiet.id)!;
    expect(after).toMatchObject({ newspaperOnly: false, coverage: 'suggested' });
    expect(after.sources).toMatchObject([{ portal_id: 'pseb', confirmed: false }]);
  });

  it('a removed client that comes back through an answer keeps the sources it had', () => {
    seedClients();
    const quiet = listClients().find(c => c.name === 'Quiet Org')!;
    updateClient(quiet.id, { newspaperOnly: false, sources: [{ kind: 'portal', portal_id: 'pseb' }] });
    removeClient(quiet.id);
    saveFoundVia(`${PREFIX}3`, { answer: 'other' });
    expect(listClients().find(c => c.id === quiet.id)!.sources).toMatchObject([{ portal_id: 'pseb', confirmed: true }]);
  });

  it('refuses a found-via answer for a tender this profile does not hold', () => {
    db.prepare('DELETE FROM tender_profile_state WHERE tender_id = ?').run(`${PREFIX}1`);
    expect(saveFoundVia(`${PREFIX}1`, { answer: 'newspaper' })).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM tender_found_via').get()).toEqual({ n: 0 });
  });

  it('counts a confirmed client that never had a listing as quiet from the day it was confirmed', () => {
    addTender('16', 'Silent Org', 'manual', 'Under Review');
    seedClients();
    const silent = () => listClients().find(c => c.name === 'Silent Org')!;
    updateClient(silent().id, {
      newspaperOnly: false,
      sources: [{ kind: 'own_site', url: 'https://silent.example.org' }]
    });
    expect(silent()).toMatchObject({ lastSeenAt: null, quiet: false });
    db.prepare('UPDATE clients SET updated_at = ? WHERE id = ?').run(daysFromNow(-100, 5), silent().id);
    expect(silent().quiet).toBe(true);
    saveFoundVia(`${PREFIX}16`, { answer: 'own_site', url: 'https://silent.example.org' });
    expect(silent().quiet).toBe(true); // a later answer does not restart the clock
  });

  it('keeps the found-via answer when two copies of a tender are merged', () => {
    addTender('12', 'Merge Org', 'manual', 'Under Review');
    addTender('13', 'Merge Org', 'pseb', 'Under Review');
    saveFoundVia(`${PREFIX}12`, { answer: 'newspaper' });
    expect(mergeDuplicateTenders(`${PREFIX}13`, `${PREFIX}12`)).toBe(true);
    expect(db.prepare('SELECT tender_id, answer FROM tender_found_via').all()).toEqual([
      { tender_id: `${PREFIX}13`, answer: 'newspaper' }
    ]);
  });
  it('API: lists clients with a summary, saves sources, answers prompts and sets the quiet days', async () => {
    const app = createApp();
    const first = await request(app).get('/api/clients');
    expect(first.status).toBe(200);
    expect(first.body.summary).toEqual({ total: 3, covered: 0, quiet: 0 });
    expect(first.body.quietDays).toBe(60);
    expect(first.body.prompts).toEqual([]);

    addTender('14', 'Api Org', 'manual', 'Under Review');
    expect((await request(app).get('/api/clients')).body.prompts.length).toBe(1);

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
      .send({ tender_id: `${PREFIX}14`, answer: 'newspaper' });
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
    expect(days.body).toMatchObject({ success: true, quietDays: 90 });
    expect(days.body.clients.length).toBeGreaterThan(0); // the list comes back with fresh Quiet marks

    const confirmed = await request(app).post('/api/clients/confirm-suggested').send({});
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.confirmed).toBeGreaterThan(0);
    const removed = await request(app).delete(`/api/clients/${hec.id}`);
    expect(removed.status).toBe(200);
    expect(removed.body.clients.map((c: { id: number }) => c.id)).not.toContain(hec.id);
    expect((await request(app).delete(`/api/clients/${hec.id}`)).status).toBe(404);
  });
});
