import { db } from '../connection.js';
import { openProfileAwareDatabase } from '../profileContext.js';

/** Setting holding the last monthly restore drill (UP-8). It describes this PC's backup folder. */
export const RESTORE_DRILL_KEY = 'health_restore_drill';

export interface RestoredDatabaseFacts {
  /** SQLite's `integrity_check` answer: `ok` or its first complaint. */
  integrity: string;
  tenders: number;
  /** Stored paths of the saved files the database lists (Firm Vault records and proposal drafts). */
  files: string[];
}

/** Reads a restored copy of the database, read-only: is it sound, what does it hold, which files does it expect. */
export function inspectRestoredDatabase(dbPath: string): RestoredDatabaseFacts {
  const copy = openProfileAwareDatabase(dbPath, { readonly: true, fileMustExist: true });
  try {
    const integrity = String(copy.pragma('integrity_check(1)', { simple: true }));
    const tenders = (copy.prepare('SELECT COUNT(*) AS c FROM tenders').get() as { c: number }).c;
    const rows = copy
      .prepare(
        `SELECT local_path AS stored FROM knowledge_base_items
         UNION SELECT docx_path FROM proposal_drafts
         UNION SELECT working_docx_path FROM proposal_drafts
         UNION SELECT xlsx_path FROM proposal_drafts`
      )
      .all() as { stored: string | null }[];
    return { integrity, tenders, files: rows.map(r => r.stored).filter((s): s is string => Boolean(s)) };
  } finally {
    copy.close();
  }
}

/** How many tenders the live database holds, to compare the restored copy with. */
export function countLiveTenders(): number {
  return (db.prepare('SELECT COUNT(*) AS c FROM tenders').get() as { c: number }).c;
}
