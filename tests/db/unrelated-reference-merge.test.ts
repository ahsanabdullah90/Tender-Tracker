import { describe, it, expect, beforeEach } from 'vitest';
import { db, initDatabase, createManualTender } from '../../src/server/db/index.js';
import { findCanonicalMatch } from '../../src/server/services/deduplicator.js';
import { daysFromNow } from '../setup/dates.js';

// D3-1: two unrelated tenders must not merge because of a generic reference or a shared rule citation.
function insert(title: string, org: string, closing: string, portal: string, ref: string): string {
  const row = createManualTender({ title, organization: org, closing_date: closing });
  db.prepare(
    `UPDATE tenders SET portal_id = ?, reference_no = ?, reference_norm = ?, ingestion_status = 'ready',
       description = ? WHERE id = ?`
  ).run(
    portal,
    ref,
    ref.toLowerCase().replace(/[^a-z0-9]/g, ''),
    `Bids invited under SPP Rules-2010. ${title}`,
    row.id
  );
  return row.id;
}

describe('unrelated tenders stay apart (D3-1)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM document_ingest_jobs').run();
    db.prepare('DELETE FROM tenders').run();
  });

  it('does not merge on the generic reference "Tender Notice 2026"', () => {
    insert(
      'Supply of furniture for government schools',
      'School Education Department Sindh',
      daysFromNow(40),
      'sppra',
      'TENDER NOTICE 2026'
    );
    const match = findCanonicalMatch({
      referenceNo: 'TENDER NOTICE 2026',
      title: 'Procurement of medical equipment for district hospital',
      organization: 'Health Department Punjab',
      closingDate: daysFromNow(9),
      portalId: 'ppra'
    });
    expect(match.isDuplicate).toBe(false);
  });

  it('does not merge on a rule citation found in the description text', () => {
    insert(
      'Supply of furniture for government schools',
      'School Education Department Sindh',
      daysFromNow(40),
      'sppra',
      'SED/FURN/2026-14'
    );
    const match = findCanonicalMatch({
      referenceNo: 'PHD/EQ/2026-88',
      title: 'Procurement of medical equipment for district hospital',
      organization: 'Health Department Punjab',
      closingDate: daysFromNow(9),
      portalId: 'ppra',
      description: 'Bids are invited under SPP Rules-2010 for medical equipment.'
    });
    expect(match.isDuplicate).toBe(false);
  });

  it('still merges the same agency reference listed on two portals', () => {
    const id = insert(
      'Supply of 40 laptops',
      'Federal Directorate of Education',
      daysFromNow(10),
      'sppra',
      'FDE/IT/2026-77'
    );
    const match = findCanonicalMatch({
      referenceNo: 'FDE/IT/2026-77',
      title: 'Supply of 40 laptops for schools',
      organization: 'Federal Directorate of Education',
      closingDate: daysFromNow(10),
      portalId: 'ppra'
    });
    expect(match).toMatchObject({ isDuplicate: true, matchedTenderId: id, tier: 'reference' });
  });

  it('refuses a strong reference match across portals when organisation, title and deadline all disagree', () => {
    insert(
      'Supply of furniture for government schools',
      'School Education Department Sindh',
      daysFromNow(40),
      'sppra',
      'XYZ/2026-55/AB'
    );
    const match = findCanonicalMatch({
      referenceNo: 'XYZ/2026-55/AB',
      title: 'Procurement of medical equipment for district hospital',
      organization: 'Health Department Punjab',
      closingDate: daysFromNow(9),
      portalId: 'ppra'
    });
    expect(match.tier).not.toBe('reference');
  });

  it('refuses the same match on the same portal too (D-3b)', () => {
    insert(
      'Supply of furniture for government schools',
      'School Education Department Sindh',
      daysFromNow(40),
      'ppra',
      'XYZ/2026-55/AB'
    );
    const match = findCanonicalMatch({
      referenceNo: 'XYZ/2026-55/AB',
      title: 'Procurement of medical equipment for district hospital',
      organization: 'Health Department Punjab',
      closingDate: daysFromNow(9),
      portalId: 'ppra'
    });
    expect(match.tier).not.toBe('reference');
  });

  it('still merges a same-agency re-publish on the same portal with a new title and deadline (D-3b)', () => {
    const id = insert(
      'Supply of 40 laptops',
      'Federal Directorate of Education',
      daysFromNow(10),
      'ppra',
      'FDE/IT/2026-77'
    );
    const match = findCanonicalMatch({
      referenceNo: 'FDE/IT/2026-77',
      title: 'Supply of 40 laptops for schools',
      organization: 'Federal Directorate of Education',
      closingDate: daysFromNow(30),
      portalId: 'ppra'
    });
    expect(match).toMatchObject({ isDuplicate: true, matchedTenderId: id, tier: 'reference' });
  });

  it('does not merge on a weak reference when only the deadline is close (D-3b)', () => {
    insert(
      'Supply of furniture for government schools',
      'School Education Department Sindh',
      daysFromNow(10),
      'ppra',
      'REF-12'
    );
    const match = findCanonicalMatch({
      referenceNo: 'REF-12',
      title: 'Procurement of medical equipment for district hospital',
      organization: 'Health Department Punjab',
      closingDate: daysFromNow(10),
      portalId: 'ppra'
    });
    expect(match.tier).not.toBe('reference');
  });
});
