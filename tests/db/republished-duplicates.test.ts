import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeEach } from 'vitest';
import { DOSSIERS_DIR } from '../../src/server/domain/paths.js';
import { mergeRepublishedDuplicates, listSamePortalReferenceRows } from '../../src/server/db/index.js';
import {
  db,
  initDatabase,
  createManualTender,
  getTenderById,
  getAppSetting,
  backfillExistingTenderDocumentJobs,
  getJobsForTender
} from '../../src/server/db/index.js';
import { findCanonicalMatch, isSamePortalRepublish } from '../../src/server/services/deduplicator.js';
import {
  sweepRepublishedDuplicates,
  REPUBLISHED_DUPLICATES_SWEEP_KEY
} from '../../src/server/services/republishedDuplicates.js';

const REF = 'EPADS-S-26120847498';
const ORG = 'Bakhtawar Cadet College for Girls SBA';
const title = (wp: string) =>
  `Supplying Installation 50 KV on Grid Solar PV system with N Type Solar PV Modules comprising ${wp} WP 3-Phase Grid Inverter`;
const inDays = (d: number) => new Date(Date.now() + d * 86400000).toISOString();

function insert(
  wp: string,
  closingDays: number,
  extra: { portal?: string; status?: string; bookmarked?: number; ref?: string } = {}
): string {
  const row = createManualTender({ title: title(wp), organization: ORG, closing_date: inDays(closingDays) });
  db.prepare(
    `UPDATE tenders_ps SET portal_id = ?, reference_no = ?, reference_norm = ?, pipeline_status = ?, is_bookmarked = ?,
       ingestion_status = 'ready' WHERE id = ?`
  ).run(
    extra.portal ?? 'sppra',
    extra.ref ?? REF,
    (extra.ref ?? REF).toLowerCase().replace(/[^a-z0-9]/g, ''),
    extra.status ?? 'New Opportunity',
    extra.bookmarked ?? 0,
    row.id
  );
  return row.id;
}

describe('a portal re-publishing a tender under the same reference (DED-8)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('DELETE FROM tenders').run();
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(REPUBLISHED_DUPLICATES_SWEEP_KEY);
  });

  it('matches the re-published listing to the stored tender even when one title word changed', () => {
    const id = insert('550', 5);
    const match = findCanonicalMatch({
      referenceNo: REF,
      title: title('640'),
      organization: ORG,
      closingDate: inDays(11),
      portalId: 'sppra'
    });
    expect(match).toMatchObject({ isDuplicate: true, matchedTenderId: id, tier: 'reference' });
  });

  it('still keeps a different lot, and another portal with a swapped word, apart', () => {
    insert('550 Lot 1', 5);
    expect(
      findCanonicalMatch({
        referenceNo: REF,
        title: title('550 Lot 2'),
        organization: ORG,
        closingDate: inDays(5),
        portalId: 'sppra'
      }).tier
    ).not.toBe('reference');
    expect(
      findCanonicalMatch({
        referenceNo: REF,
        title: title('640'),
        organization: ORG,
        closingDate: inDays(11),
        portalId: 'epads'
      }).tier
    ).not.toBe('reference');
  });

  it('merges stored copies once: keeps the newest publication and carries the star over', () => {
    const older = insert('550', 5, { bookmarked: 1 });
    const newer = insert('640', 11);
    const otherPortal = insert('640', 11, { portal: 'ppra' });

    expect(sweepRepublishedDuplicates()).toBe(1);
    expect(getTenderById(older)).toBeNull();
    expect(getTenderById(newer)?.is_bookmarked).toBe(1);
    expect(getTenderById(otherPortal)).not.toBeNull();
    expect(getAppSetting(REPUBLISHED_DUPLICATES_SWEEP_KEY)).toBe('done');

    insert('550', 5);
    expect(sweepRepublishedDuplicates()).toBe(0);
  });

  it('keeps the copy the operator moved into the Pipeline and never removes a Pipeline copy', () => {
    const planned = insert('550', 5, { status: 'Planned' });
    const fresh = insert('640', 11);
    expect(sweepRepublishedDuplicates()).toBe(1);
    expect(getTenderById(planned)).not.toBeNull();
    expect(getTenderById(fresh)).toBeNull();

    const a = insert('700', 5, { status: 'Planned', ref: 'EPADS-S-111222333' });
    const b = insert('710', 6, { status: 'Submitted', ref: 'EPADS-S-111222333' });
    expect(sweepRepublishedDuplicates({ force: true })).toBe(0);
    expect(getTenderById(a)).not.toBeNull();
    expect(getTenderById(b)).not.toBeNull();
  });

  it('keeps a Watching copy over a Passed one, and the keeper takes the Watching status', () => {
    const watching = insert('550', 5, { status: 'Watching' });
    const passed = insert('640', 11, { status: 'Passed' });
    expect(sweepRepublishedDuplicates()).toBe(1);
    expect(getTenderById(watching)).not.toBeNull();
    expect(getTenderById(passed)).toBeNull();

    const older = insert('720', 5, { status: 'Watching', ref: 'EPADS-S-999888777' });
    const newest = insert('730', 11, { ref: 'EPADS-S-999888777' });
    expect(sweepRepublishedDuplicates({ force: true })).toBe(1);
    expect(getTenderById(older)).toBeNull();
    expect(getTenderById(newest)?.pipeline_status).toBe('Watching');

    const starred = insert('700', 5, { bookmarked: 1, ref: 'EPADS-S-555666777' });
    const passed2 = insert('710', 11, { status: 'Passed', ref: 'EPADS-S-555666777' });
    expect(sweepRepublishedDuplicates({ force: true })).toBe(1);
    expect(getTenderById(starred)).not.toBeNull();
    expect(getTenderById(passed2)).toBeNull();
  });

  it('moves the removed copy files to the keeper and keeps the keeper summary', () => {
    const older = insert('550', 5);
    const newer = insert('640', 11);
    const dir = path.join(DOSSIERS_DIR, older);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'boq.pdf'), 'x');
    const dossier = [
      {
        label: 'BOQ',
        localPath: `/api/dossiers/${older}/boq.pdf`,
        originalUrl: 'https://x.test/boq.pdf',
        mimeType: 'application/pdf',
        sha256: 'abc'
      }
    ];
    db.prepare('UPDATE tenders SET cached_dossiers = ?, attachment_urls = ? WHERE id = ?').run(
      JSON.stringify(dossier),
      JSON.stringify(['https://x.test/boq.pdf']),
      older
    );
    db.prepare('UPDATE tenders SET structured_summary = ? WHERE id = ?').run('{"keep":1}', newer);

    expect(sweepRepublishedDuplicates()).toBe(1);
    const keeper = getTenderById(newer) as unknown as {
      structured_summary: unknown;
      attachment_urls: string[];
      cached_dossiers: Array<{ localPath: string }>;
    };
    expect(keeper.structured_summary).toEqual({ keep: 1 });
    expect(keeper.attachment_urls).toContain('https://x.test/boq.pdf');
    const moved = keeper.cached_dossiers[0].localPath;
    expect(moved).toContain(`/api/dossiers/${newer}/`);
    expect(fs.existsSync(path.join(DOSSIERS_DIR, newer, path.basename(decodeURIComponent(moved))))).toBe(true);
  });

  it('does not merge same-reference tenders on a portal that is not EPADS-backed', () => {
    const a = insert('550', 5, { portal: 'ppra' });
    const b = insert('640', 11, { portal: 'ppra' });
    expect(sweepRepublishedDuplicates()).toBe(0);
    expect(getTenderById(a)).not.toBeNull();
    expect(getTenderById(b)).not.toBeNull();
    expect(
      isSamePortalRepublish(
        { title: title('640'), organization: ORG, portalId: 'ppra' },
        { title: title('550'), organization: ORG, portal_id: 'ppra' },
        'epadss26120847498'
      )
    ).toBe(false);
  });

  it('never merges two different items that share one reference', () => {
    const laptops = createManualTender({ title: 'Supply of Laptops', organization: ORG, closing_date: inDays(5) });
    const printers = createManualTender({ title: 'Supply of Printers', organization: ORG, closing_date: inDays(6) });
    for (const id of [laptops.id, printers.id]) {
      db.prepare(
        "UPDATE tenders SET portal_id = 'sppra', reference_no = ?, reference_norm = ?, ingestion_status = 'ready' WHERE id = ?"
      ).run(REF, REF.toLowerCase().replace(/[^a-z0-9]/g, ''), id);
    }
    expect(sweepRepublishedDuplicates()).toBe(0);
    expect(
      findCanonicalMatch({
        referenceNo: REF,
        title: 'Supply of Printers',
        organization: ORG,
        closingDate: inDays(6),
        portalId: 'sppra',
        excludeTenderId: printers.id
      }).tier
    ).not.toBe('reference');
  });

  it('merges a group in one step and a re-run does not repeat the copy notes', () => {
    const older = insert('550', 5);
    const newer = insert('640', 11);
    db.prepare('UPDATE tenders_ps SET status_notes = ? WHERE id = ?').run('Call the buyer', older);
    const rows = () => listSamePortalReferenceRows();
    const [copy, keeper] = [older, newer].map(id => rows().find(r => r.id === id)!);
    expect(mergeRepublishedDuplicates(keeper, [copy])).toBe(1);
    expect(getTenderById(older)).toBeNull();
    expect((getTenderById(newer) as unknown as { status_notes: string }).status_notes).toBe('Call the buyer');

    // A stale second run with the same copy row changes nothing (the copy is gone, its note is already there).
    const staleKeeper = { ...keeper, status_notes: 'Call the buyer' };
    expect(mergeRepublishedDuplicates(staleKeeper, [copy])).toBe(0);
    expect((getTenderById(newer) as unknown as { status_notes: string }).status_notes).toBe('Call the buyer');
  });
});

describe('startup document backfill limited to given tenders (DA-10)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('DELETE FROM tenders').run();
  });

  it('queues only the tenders it is given, and nothing for an empty list', () => {
    const make = (n: number) => {
      const row = createManualTender({
        title: `Solar supply ${n}`,
        organization: 'PPRA',
        direct_url: `https://eproc.punjab.gov.pk/Tenders/doc-${n}.pdf`,
        closing_date: inDays(5)
      });
      db.prepare(
        `UPDATE tenders_ps SET doc_fetch_status = 'none', cached_dossiers = '[]', pipeline_status = 'New Opportunity' WHERE id = ?`
      ).run(row.id);
      return row.id;
    };
    const first = make(1);
    const second = make(2);

    expect(backfillExistingTenderDocumentJobs(undefined, [])).toBe(0);
    expect(backfillExistingTenderDocumentJobs(undefined, [second])).toBe(1);
    expect(getJobsForTender(first)).toHaveLength(0);
    expect(getJobsForTender(second)).toHaveLength(1);
  });
});
