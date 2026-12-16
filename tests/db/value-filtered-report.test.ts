import { describe, it, expect, beforeEach } from 'vitest';
import { db, initDatabase } from '../../src/server/db/index.js';
import { listValueFilteredListings } from '../../src/server/db/repositories/valueFilteredReportRepo.js';

// D-3c: read-only list of listings filtered out for value; nothing is changed or restored.
function addFiltered(id: string, reason: string, estimatedValue: string | null): void {
  db.prepare(
    `INSERT INTO filtered_tenders (id, canonical_id, title, portal_id, reason, estimated_value)
     VALUES (?, ?, ?, 'ppra', ?, ?)`
  ).run(id, id, `Tender ${id}`, reason, estimatedValue);
}

describe('listValueFilteredListings (D-3c)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM filtered_tenders').run();
  });

  it('lists only under_value listings, lowest value first, and changes nothing', () => {
    addFiltered('a', 'under_value', 'PKR 2,500,000');
    addFiltered('b', 'under_value', 'PKR 12 million');
    addFiltered('c', 'no_keyword', 'PKR 1,000,000');
    addFiltered('d', 'under_value', null);
    const rows = listValueFilteredListings(db);
    expect(rows.map(r => r.id)).toEqual(['a', 'b', 'd']);
    expect(rows[0].valuePkr).toBe(2_500_000);
    expect(db.prepare('SELECT COUNT(*) AS n FROM filtered_tenders').get()).toEqual({ n: 4 });
  });
});
