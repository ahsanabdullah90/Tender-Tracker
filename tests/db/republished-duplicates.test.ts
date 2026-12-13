import { describe, it, expect, beforeEach } from 'vitest';
import {
  db,
  initDatabase,
  createManualTender,
  getTenderById,
  getAppSetting,
  backfillExistingTenderDocumentJobs,
  getJobsForTender
} from '../../src/server/db/index.js';
import { findCanonicalMatch } from '../../src/server/services/deduplicator.js';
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
    `UPDATE tenders SET portal_id = ?, reference_no = ?, reference_norm = ?, pipeline_status = ?, is_bookmarked = ?,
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
        `UPDATE tenders SET doc_fetch_status = 'none', cached_dossiers = '[]', pipeline_status = 'New Opportunity' WHERE id = ?`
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
