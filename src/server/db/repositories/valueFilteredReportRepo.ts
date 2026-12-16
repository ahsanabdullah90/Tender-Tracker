import type Database from 'better-sqlite3';
import { parseTenderValuePkr } from '../../domain/tenderExclusions.js';

/** A Filtered out listing held back for its estimated value (D-3c). */
export interface ValueFilteredListing {
  id: string;
  title: string;
  portalId: string;
  estimatedValue: string | null;
  valuePkr: number | null;
  filteredAt: string;
}

/**
 * Read-only: the Filtered out listings whose reason is `under_value`, lowest value first. It takes the
 * database as an argument so the report script can open the live file read-only without starting the app's
 * own connection. The old bid-security bug could put a tender here on a deposit figure (docs/12, D-3).
 */
export function listValueFilteredListings(database: Database.Database): ValueFilteredListing[] {
  const rows = database
    .prepare(
      `SELECT id, title, portal_id, estimated_value, filtered_at FROM filtered_tenders WHERE reason = 'under_value'`
    )
    .all() as { id: string; title: string; portal_id: string; estimated_value: string | null; filtered_at: string }[];
  return rows
    .map(r => ({
      id: r.id,
      title: r.title,
      portalId: r.portal_id,
      estimatedValue: r.estimated_value,
      valuePkr: parseTenderValuePkr(r.estimated_value),
      filteredAt: r.filtered_at
    }))
    .sort((a, b) => (a.valuePkr ?? Infinity) - (b.valuePkr ?? Infinity));
}
