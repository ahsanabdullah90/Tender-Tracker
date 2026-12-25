import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { acceptAlert, db, getTenderById, initDatabase, proposeLaterDeadline } from '../../src/server/db/index.js';
import {
  getDateReadings,
  listDatesToCheck,
  recordDateReading
} from '../../src/server/db/repositories/dateReadingsRepo.js';
import { applyRescanToExistingTender } from '../../src/server/scrapers/ingest/ingestRescan.js';
import { recordNewTenderDates } from '../../src/server/scrapers/ingest/ingestShared.js';
import { applyDocumentResultToTender } from '../../src/server/services/documentApply.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { daysFromNow } from '../setup/dates.js';

const PREFIX = 't-dates-';
const id = (n: string) => `${PREFIX}${n}`;
const app = createApp();

function addTender(n: string, closing: string | null, status = 'New Opportunity') {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status)
     VALUES (?, ?, 'ppra', 'PPRA', 'Supply of equipment', 'Client', 'https://example.com/t', ?, 'New Opportunity', 'ready')`
  ).run(id(n), id(n), closing);
  db.prepare('UPDATE tenders_ps SET pipeline_status = ? WHERE id = ?').run(status, id(n));
}

const listed = () =>
  listDatesToCheck()
    .filter(i => i.tenderId.startsWith(PREFIX))
    .map(i => `${i.tenderId.slice(PREFIX.length)}:${i.problem}`);

const cleanup = () => db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();

describe('dates to check (UP-6)', () => {
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('lists open tenders with no date, followed ones first, and leaves out dropped and submitted ones', () => {
    addTender('a', null);
    addTender('b', null, 'Under Review');
    addTender('c', null, 'Passed');
    addTender('d', null, 'Submitted');
    addTender('e', daysFromNow(10));
    expect(listed()).toEqual(['b:no_date', 'a:no_date']);
  });

  it('records what a re-scan and a document say and flags the tender when they differ', () => {
    const stored = daysFromNow(10);
    addTender('a', stored);
    applyRescanToExistingTender(
      getTenderById(id('a'))!,
      { title: 'Supply of equipment', directUrl: 'https://example.com/t', closingDate: stored } as never,
      PORTAL_DEFINITIONS.find(p => p.id === 'ppra') ?? PORTAL_DEFINITIONS[0],
      [],
      { trustListingDeadline: true }
    );
    expect(listed()).toEqual([]);

    applyDocumentResultToTender(
      getTenderById(id('a'))!,
      { closingDateISO: daysFromNow(14), docType: 'primary', confidence: 'medium' } as never,
      { label: 'notice.pdf', allowAutoExpire: false }
    );
    expect(
      getDateReadings(id('a'))
        .map(r => r.source)
        .sort()
    ).toEqual(['html_row', 'primary_doc']);
    expect(listed()).toEqual(['a:sources_differ']);
  });

  it('shows the readings, and "date is right" silences them until a source gives another day', async () => {
    addTender('a', daysFromNow(10));
    recordDateReading(id('a'), 'primary_doc', 'notice.pdf', daysFromNow(14), { at: daysFromNow(-2) });

    const list = await request(app).get('/api/dates-to-check').expect(200);
    expect(list.body.items.map((i: { tenderId: string }) => i.tenderId)).toContain(id('a'));
    const one = await request(app)
      .get(`/api/dates-to-check/${id('a')}`)
      .expect(200);
    expect(one.body).toMatchObject({ problem: 'sources_differ' });

    await request(app)
      .post(`/api/dates-to-check/${id('a')}/confirm`)
      .expect(200);
    expect(listed()).toEqual([]);
    // The same day read again changes nothing; a different day reopens it.
    recordDateReading(id('a'), 'primary_doc', 'notice.pdf', daysFromNow(14), { at: daysFromNow(1) });
    expect(listed()).toEqual([]);
    recordDateReading(id('a'), 'primary_doc', 'notice.pdf', daysFromNow(20), { at: daysFromNow(2) });
    expect(listed()).toEqual(['a:sources_differ']);
  });

  it('keeps a past-dated tender on the list while a source says it is still open', () => {
    addTender('a', daysFromNow(-3));
    recordDateReading(id('a'), 'html_row', 'PPRA', daysFromNow(5));
    expect(listed()).toEqual(['a:sources_differ']);
  });

  it('keeps the listing and every document date of a new tender', () => {
    addTender('a', daysFromNow(10));
    recordNewTenderDates(id('a'), 'PPRA', daysFromNow(10), [
      { dossier: { originalName: 'add.pdf' }, result: { docType: 'corrigendum', closingDateISO: daysFromNow(12) } }
    ] as never);
    expect(
      getDateReadings(id('a'))
        .map(r => `${r.source}:${r.origin}`)
        .sort()
    ).toEqual(['corrigendum_doc:add.pdf', 'html_row:PPRA']);
  });

  it('takes a date the operator typed as settled', async () => {
    addTender('a', null);
    recordDateReading(id('a'), 'primary_doc', 'notice.pdf', daysFromNow(14), { at: daysFromNow(-1) });
    await request(app)
      .patch(`/api/tenders/${id('a')}`)
      .send({ closing_date: daysFromNow(10) })
      .expect(200);
    expect(listed()).toEqual([]);
  });

  it('keeps two documents apart, and reading them again after a check reopens nothing', async () => {
    const stored = daysFromNow(10);
    addTender('a', stored);
    const read = (closing: string, fileKey: string) =>
      applyDocumentResultToTender(
        getTenderById(id('a'))!,
        { closingDateISO: closing, docType: 'primary', confidence: 'medium' } as never,
        { label: 'Tender Document', fileKey, allowAutoExpire: false }
      );
    const earlier = daysFromNow(7);
    read(earlier, 'sha-one');
    read(stored, 'sha-two');
    expect(getDateReadings(id('a'))).toHaveLength(2);
    expect(listed()).toEqual(['a:sources_differ']);

    await request(app)
      .post(`/api/dates-to-check/${id('a')}/confirm`)
      .expect(200);
    read(earlier, 'sha-one');
    read(stored, 'sha-two');
    expect(listed()).toEqual([]);
  });

  it('lists a tender again when a document replaces the date the operator had checked', () => {
    addTender('a', daysFromNow(5));
    recordDateReading(id('a'), 'manual', '', daysFromNow(5), { at: daysFromNow(-1) });
    applyDocumentResultToTender(
      getTenderById(id('a'))!,
      { closingDateISO: daysFromNow(13), docType: 'primary', confidence: 'medium' } as never,
      { label: 'notice.pdf', allowAutoExpire: false }
    );
    expect(listed()).toEqual(['a:sources_differ']);
  });

  it('does not call a corrigendum extension a dispute', () => {
    addTender('a', daysFromNow(15));
    db.prepare("UPDATE tenders SET deadline_source = 'corrigendum_doc' WHERE id = ?").run(id('a'));
    recordDateReading(id('a'), 'html_row', 'PPRA', daysFromNow(10));
    recordDateReading(id('a'), 'corrigendum_doc', 'Corrigendum 1', daysFromNow(15));
    expect(listed()).toEqual([]);
    recordDateReading(id('a'), 'html_row', 'PPRA', daysFromNow(20));
    expect(listed()).toEqual(['a:sources_differ']);
  });
  it('does not reopen a checked date for a source first seen with an earlier day', async () => {
    addTender('a', daysFromNow(10));
    await request(app)
      .post(`/api/dates-to-check/${id('a')}/confirm`)
      .expect(200);
    recordDateReading(id('a'), 'html_row', 'PPRA', daysFromNow(5), { at: daysFromNow(1) });
    expect(listed()).toEqual([]);
    // The same source moving to another day afterwards is news.
    recordDateReading(id('a'), 'html_row', 'PPRA', daysFromNow(7), { at: daysFromNow(2) });
    expect(listed()).toEqual(['a:sources_differ']);
  });
  it('counts an alert decided with its date line unticked as checked', () => {
    addTender('a', daysFromNow(10));
    const later = daysFromNow(14);
    recordDateReading(id('a'), 'html_row', 'PPRA', later);
    proposeLaterDeadline(id('a'), later, 'later', 'earlier');
    expect(listed()).toEqual(['a:sources_differ']);
    const alert = db.prepare('SELECT id FROM corrigendum_logs WHERE tender_id = ?').get(id('a')) as { id: string };
    acceptAlert(alert.id, [{ field: 'closing_date', apply: false }]);
    expect(listed()).toEqual([]);
  });
  it('answers 404 for an unknown tender', async () => {
    expect((await request(app).get('/api/dates-to-check/nope')).status).toBe(404);
    expect((await request(app).post('/api/dates-to-check/nope/confirm')).status).toBe(404);
  });
});
