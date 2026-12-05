import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { db, initDatabase } from '../../src/server/db/index.js';
import { deleteTenders, isTenderSuppressed } from '../../src/server/db/repositories/tenderLifecycleRepo.js';
import {
  cleanExpiredFilteredTenders,
  getFilteredTender,
  listFilteredTenders,
  recordFilteredTender,
  touchFilteredTender
} from '../../src/server/db/repositories/filteredTendersRepo.js';
import { restoreFilteredTender } from '../../src/server/db/repositories/filteredRestoreRepo.js';
import { reScoreTendersAgainstTracks, saveDomainTrack } from '../../src/server/db/repositories/tracksRepo.js';
import { getJobsForTender } from '../../src/server/db/repositories/ingestJobsRepo.js';
import { holdForDocumentScope } from '../../src/server/scrapers/ingest/ingestScope.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { LOGS_DIR } from '../../src/server/domain/paths.js';
import { REMOVAL_LOG_FILE } from '../../src/server/domain/tenderRemoval.js';

const PREFIX = 't-filtered-';
const FUTURE = '2099-01-15T09:00:00.000Z';
const portal = PORTAL_DEFINITIONS[0];

function insertTender(id: string, title: string, status: 'ready' | 'awaiting_scope', extra: { viewed?: 0 | 1 } = {}) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, viewed, attachment_urls, domain_tracks, matched_keywords)
     VALUES (?, ?, 'punjab_eproc', 'Punjab e-Procurement', ?, 'Works Department', 'https://example.com/t', ?,
       'New Opportunity', ?, ?, '["https://example.com/docs/notice.pdf"]', '[]', '[]')`
  ).run(id, id, title, FUTURE, status, extra.viewed ?? 0);
}

const status = (id: string) =>
  (db.prepare('SELECT ingestion_status FROM tenders WHERE id = ?').get(id) as { ingestion_status: string } | undefined)
    ?.ingestion_status;

describe('Filtered out list (MATCH-7)', () => {
  const cleanup = () => {
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM deleted_tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare('DELETE FROM filtered_tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    fs.rmSync(path.join(LOGS_DIR, REMOVAL_LOG_FILE), { force: true });
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('writes nothing when a scan sees an unchanged listing again, but records real changes', () => {
    const listing = {
      id: `${PREFIX}same`,
      title: 'Solar geyser',
      portal_id: 'punjab_eproc',
      closing_date: '2099-01-15T09:00:00.000Z',
      reason: 'no_keyword' as const
    };
    recordFilteredTender(listing);
    const seenAt = '2026-01-01 00:00:00';
    db.prepare('UPDATE filtered_tenders SET last_seen_at = datetime(?, ?) WHERE id = ?').run(
      'now',
      '-1 hour',
      listing.id
    );
    const lastSeen = () => getFilteredTender(listing.id)?.last_seen_at;
    const before = lastSeen();

    recordFilteredTender(listing);
    expect(lastSeen()).toBe(before);

    recordFilteredTender({ ...listing, closing_date: '2099-02-01T09:00:00.000Z' });
    expect(getFilteredTender(listing.id)?.closing_date).toBe('2099-02-01T09:00:00.000Z');

    db.prepare('UPDATE filtered_tenders SET last_seen_at = ? WHERE id = ?').run(seenAt, listing.id);
    recordFilteredTender({ ...listing, closing_date: '2099-02-01T09:00:00.000Z' });
    expect(lastSeen()).not.toBe(seenAt);
  });

  it('keeps the title and reason of a tender removed for matching no keyword', () => {
    insertTender(`${PREFIX}docs`, 'Supply of office furniture', 'awaiting_scope');

    const result = deleteTenders([`${PREFIX}docs`], 'no-track-match');

    expect(result.deletedCount).toBe(1);
    expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(`${PREFIX}docs`)).toBeUndefined();
    const row = getFilteredTender(`${PREFIX}docs`);
    expect(row).toMatchObject({
      title: 'Supply of office furniture',
      organization: 'Works Department',
      portal_name: 'Punjab e-Procurement',
      direct_url: 'https://example.com/t',
      closing_date: FUTURE,
      reason: 'documents_no_match'
    });
  });

  it('does not list a tender the operator deleted or one that expired', () => {
    insertTender(`${PREFIX}user`, 'Tender the operator deleted', 'ready');
    insertTender(`${PREFIX}expired`, 'Tender that expired', 'ready');
    recordFilteredTender({ id: `${PREFIX}user`, title: 'x', portal_id: 'punjab_eproc', reason: 'no_keyword' });

    deleteTenders([`${PREFIX}user`], 'user');
    deleteTenders([`${PREFIX}expired`], 'auto-expired');

    expect(getFilteredTender(`${PREFIX}user`)).toBeNull();
    expect(getFilteredTender(`${PREFIX}expired`)).toBeNull();
  });

  it('records a listing with no documents instead of dropping it silently', () => {
    const item = {
      title: 'Construction of road from Chak 12 to Chak 14',
      organization: 'Highways Division',
      directUrl: 'https://example.com/road',
      closingDate: FUTURE,
      publishDate: null,
      referenceNo: 'HD/2099/12'
    };

    const result = holdForDocumentScope(`${PREFIX}nodocs`, item as never, portal, [], {
      reason: 'ignore_word',
      detail: '"construction" matched Works, but the ignore word "road" stopped it',
      hadWantedWord: true
    });

    expect(result.matched).toBe(false);
    expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(`${PREFIX}nodocs`)).toBeUndefined();
    expect(getFilteredTender(`${PREFIX}nodocs`)).toMatchObject({
      title: item.title,
      reference_no: 'HD/2099/12',
      reason: 'ignore_word',
      had_wanted_word: 1
    });
  });

  it('skips a listing that already closed and lists a held one while its documents are read', () => {
    const closed = { title: 'Old tender', organization: 'X', directUrl: 'https://example.com/old' };
    holdForDocumentScope(
      `${PREFIX}closed`,
      { ...closed, closingDate: '2020-01-01T09:00:00.000Z' } as never,
      portal,
      []
    );
    expect(getFilteredTender(`${PREFIX}closed`)).toBeNull();

    const held = { title: 'Annual procurement plan', organization: 'X', directUrl: 'https://example.com/held' };
    const result = holdForDocumentScope(`${PREFIX}held`, { ...held, closingDate: FUTURE } as never, portal, [
      'https://example.com/docs/plan.pdf'
    ]);
    expect(result.awaitingScope).toBe(true);
    expect(status(`${PREFIX}held`)).toBe('awaiting_scope');
    expect(getFilteredTender(`${PREFIX}held`)).toMatchObject({ reason: 'no_keyword' });
  });

  it('lists a tender removed before the list existed when a scan sees it again', () => {
    db.prepare(
      `INSERT INTO deleted_tenders (id, canonical_id, closing_date, reason) VALUES (?, ?, ?, 'no-track-match')`
    ).run(`${PREFIX}legacy`, `${PREFIX}legacy`, FUTURE);
    db.prepare(`INSERT INTO deleted_tenders (id, canonical_id, closing_date, reason) VALUES (?, ?, ?, 'user')`).run(
      `${PREFIX}gone`,
      `${PREFIX}gone`,
      FUTURE
    );
    const item = { title: 'Solarization of offices', organization: 'X', directUrl: 'https://example.com/s' };

    holdForDocumentScope(`${PREFIX}legacy`, { ...item, closingDate: FUTURE } as never, portal, ['https://e.com/a.pdf']);
    holdForDocumentScope(`${PREFIX}gone`, { ...item, closingDate: FUTURE } as never, portal, ['https://e.com/a.pdf']);

    expect(getFilteredTender(`${PREFIX}legacy`)).toMatchObject({ reason: 'documents_no_match' });
    expect(getFilteredTender(`${PREFIX}gone`)).toBeNull();
  });

  it('brings a listing back as a visible tender, queues its documents and lifts the suppression', () => {
    insertTender(`${PREFIX}back`, 'Solarization of district offices', 'awaiting_scope');
    deleteTenders([`${PREFIX}back`], 'no-track-match');
    expect(isTenderSuppressed(`${PREFIX}back`, `${PREFIX}back`, FUTURE)).toBe(true);

    const id = restoreFilteredTender(`${PREFIX}back`, { byOperator: true });

    expect(id).toBe(`${PREFIX}back`);
    const tender = db
      .prepare('SELECT title, ingestion_status, restored_at, doc_fetch_status FROM tenders WHERE id = ?')
      .get(`${PREFIX}back`) as { title: string; ingestion_status: string; restored_at: string | null };
    expect(tender).toMatchObject({ title: 'Solarization of district offices', ingestion_status: 'ready' });
    expect(tender.restored_at).toBeTruthy();
    expect(getJobsForTender(`${PREFIX}back`).map(j => j.url)).toEqual(['https://example.com/docs/notice.pdf']);
    expect(getFilteredTender(`${PREFIX}back`)).toBeNull();
    expect(db.prepare('SELECT 1 FROM deleted_tenders WHERE id = ?').get(`${PREFIX}back`)).toBeUndefined();
    expect(restoreFilteredTender(`${PREFIX}back`, { byOperator: true })).toBeNull();
  });

  it('never hides a tender the operator brought back, whatever the keywords say', () => {
    saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    insertTender(`${PREFIX}kept`, 'Repair of tube well', 'awaiting_scope');
    recordFilteredTender({
      id: `${PREFIX}kept`,
      title: 'Repair of tube well',
      portal_id: 'punjab_eproc',
      reason: 'no_keyword'
    });

    restoreFilteredTender(`${PREFIX}kept`, { byOperator: true });
    reScoreTendersAgainstTracks();

    expect(status(`${PREFIX}kept`)).toBe('ready');
    expect(deleteTenders([`${PREFIX}kept`], 'no-track-match').keptIds).toEqual([`${PREFIX}kept`]);
  });

  it('moves a tender to the list when a keyword change stops it matching, and back when it matches again', () => {
    const trackId = saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    insertTender(`${PREFIX}solar`, 'Solar system for the medical complex', 'ready');
    insertTender(`${PREFIX}opened`, 'Solar plant for the medical college', 'ready', { viewed: 1 });
    reScoreTendersAgainstTracks();
    expect(status(`${PREFIX}solar`)).toBe('ready');

    saveDomainTrack({ id: trackId, name: 'Solar', positive_keywords: ['solar'], negative_keywords: ['medical'] });

    expect(status(`${PREFIX}solar`)).toBe('awaiting_scope');
    expect(status(`${PREFIX}opened`)).toBe('ready');
    expect(getFilteredTender(`${PREFIX}solar`)).toMatchObject({ reason: 'keywords_changed', had_wanted_word: 1 });
    expect(getFilteredTender(`${PREFIX}solar`)?.reason_detail).toContain('medical');
    expect(listFilteredTenders().items.map(i => i.id)).toEqual([`${PREFIX}solar`]);

    const moved = (() => {
      saveDomainTrack({ id: trackId, name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
      return status(`${PREFIX}solar`);
    })();
    expect(moved).toBe('ready');
    expect(getFilteredTender(`${PREFIX}solar`)).toBeNull();
  });

  it('returns an open filtered listing to the Inbox as soon as a keyword matches it, without a scan', () => {
    saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    recordFilteredTender({
      id: `${PREFIX}lms`,
      title: 'Learning management system for colleges',
      organization: 'Higher Education Department',
      portal_id: 'punjab_eproc',
      portal_name: 'Punjab e-Procurement',
      direct_url: 'https://example.com/lms',
      closing_date: FUTURE,
      attachment_urls: ['https://example.com/docs/rfp.pdf'],
      reason: 'no_keyword'
    });
    recordFilteredTender({
      id: `${PREFIX}closed`,
      title: 'Learning management system (closed)',
      portal_id: 'punjab_eproc',
      closing_date: '2020-01-01T09:00:00.000Z',
      reason: 'no_keyword'
    });

    saveDomainTrack({ name: 'LMS', positive_keywords: ['learning management system'], negative_keywords: [] });

    const tender = db
      .prepare('SELECT ingestion_status, domain_tracks, matched_keywords, restored_at FROM tenders WHERE id = ?')
      .get(`${PREFIX}lms`) as Record<string, string | null>;
    expect(tender.ingestion_status).toBe('ready');
    expect(JSON.parse(tender.domain_tracks || '[]')).toEqual(['LMS']);
    expect(tender.restored_at).toBeNull();
    expect(getFilteredTender(`${PREFIX}lms`)).toBeNull();
    expect(getJobsForTender(`${PREFIX}lms`)).toHaveLength(1);
    expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(`${PREFIX}closed`)).toBeUndefined();
  });

  it('searches, filters and pages the list with wanted-word rows first', () => {
    for (let i = 0; i < 5; i++) {
      recordFilteredTender({
        id: `${PREFIX}p${i}`,
        title: `Purchase of medicines lot ${i}`,
        organization: 'Health Department',
        portal_id: i < 4 ? 'punjab_eproc' : 'sppra',
        portal_name: i < 4 ? 'Punjab e-Procurement' : 'SPPRA',
        reason: 'no_keyword'
      });
    }
    recordFilteredTender({
      id: `${PREFIX}w`,
      title: 'Solarization of 100% school',
      organization: 'Education Works',
      portal_id: 'sppra',
      portal_name: 'SPPRA',
      reason: 'ignore_word',
      reason_detail: 'ignore word',
      had_wanted_word: true
    });

    const all = listFilteredTenders({ limit: 2 });
    expect(all.total).toBe(6);
    expect(all.items).toHaveLength(2);
    expect(all.items[0].id).toBe(`${PREFIX}w`);
    expect(all.summary).toMatchObject({ total: 6, hadWantedWord: 1 });
    expect(all.summary.portals).toEqual([
      { portal_id: 'punjab_eproc', portal_name: 'Punjab e-Procurement', count: 4 },
      { portal_id: 'sppra', portal_name: 'SPPRA', count: 2 }
    ]);
    expect(listFilteredTenders({ limit: 2, offset: 4 }).items).toHaveLength(2);
    expect(listFilteredTenders({ search: 'solarization' }).total).toBe(1);
    expect(listFilteredTenders({ search: '100%' }).total).toBe(1);
    expect(listFilteredTenders({ search: 'health department' }).total).toBe(5);
    expect(listFilteredTenders({ portalId: 'sppra' }).total).toBe(2);
    expect(listFilteredTenders({ wantedOnly: true }).total).toBe(1);
    expect(listFilteredTenders({ reason: 'ignore_word' }).total).toBe(1);
  });

  it('keeps the first reason details, and drops rows 7 days after closing or 90 days undated', () => {
    recordFilteredTender({
      id: `${PREFIX}a`,
      title: 'A',
      portal_id: 'sppra',
      reason: 'ignore_word',
      reason_detail: 'ignore word "medical"',
      had_wanted_word: true
    });
    recordFilteredTender({ id: `${PREFIX}a`, title: 'A', portal_id: 'sppra', reason: 'documents_no_match' });
    expect(getFilteredTender(`${PREFIX}a`)).toMatchObject({
      reason: 'documents_no_match',
      reason_detail: 'ignore word "medical"',
      had_wanted_word: 1
    });
    expect(touchFilteredTender(`${PREFIX}a`)).toBe(true);
    expect(touchFilteredTender(`${PREFIX}missing`)).toBe(false);

    const day = 86400000;
    const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * day).toISOString();
    recordFilteredTender({
      id: `${PREFIX}b`,
      title: 'B',
      portal_id: 'sppra',
      closing_date: iso(-8),
      reason: 'no_keyword'
    });
    recordFilteredTender({
      id: `${PREFIX}c`,
      title: 'C',
      portal_id: 'sppra',
      closing_date: iso(-3),
      reason: 'no_keyword'
    });
    recordFilteredTender({ id: `${PREFIX}d`, title: 'D', portal_id: 'sppra', reason: 'no_keyword' });
    db.prepare(
      `UPDATE filtered_tenders SET filtered_at = datetime('now', '-91 days'), last_seen_at = datetime('now', '-30 days') WHERE id = ?`
    ).run(`${PREFIX}d`);

    expect(cleanExpiredFilteredTenders()).toBe(2);
    expect(getFilteredTender(`${PREFIX}b`)).toBeNull();
    expect(getFilteredTender(`${PREFIX}c`)).not.toBeNull();
    expect(getFilteredTender(`${PREFIX}d`)).toBeNull();
    expect(getFilteredTender(`${PREFIX}a`)).not.toBeNull();
  });
});
