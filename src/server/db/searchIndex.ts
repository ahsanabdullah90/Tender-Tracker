import type Database from 'better-sqlite3';

/**
 * The Inbox full-text search index (`tenders_fts`, FTS5, external content over `tenders`) and its three triggers.
 * Backups leave the index out (it is rebuilt from the tenders), so a restore calls `ensureSearchIndex`.
 */
export const SEARCH_INDEX_SQL = `
  CREATE VIRTUAL TABLE IF NOT EXISTS tenders_fts USING fts5(
    title,
    organization,
    reference_no,
    portal_name,
    description,
    extracted_text,
    content='tenders',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
  );

  CREATE TRIGGER IF NOT EXISTS tenders_fts_ai AFTER INSERT ON tenders BEGIN
    INSERT INTO tenders_fts(rowid, title, organization, reference_no, portal_name, description, extracted_text)
    VALUES (new.rowid, new.title, new.organization, new.reference_no, new.portal_name, new.description, new.extracted_text);
  END;

  CREATE TRIGGER IF NOT EXISTS tenders_fts_ad AFTER DELETE ON tenders BEGIN
    INSERT INTO tenders_fts(tenders_fts, rowid, title, organization, reference_no, portal_name, description, extracted_text)
    VALUES ('delete', old.rowid, old.title, old.organization, old.reference_no, old.portal_name, old.description, old.extracted_text);
  END;

  CREATE TRIGGER IF NOT EXISTS tenders_fts_au
  AFTER UPDATE OF title, organization, reference_no, portal_name, description, extracted_text ON tenders BEGIN
    INSERT INTO tenders_fts(tenders_fts, rowid, title, organization, reference_no, portal_name, description, extracted_text)
    VALUES ('delete', old.rowid, old.title, old.organization, old.reference_no, old.portal_name, old.description, old.extracted_text);
    INSERT INTO tenders_fts(rowid, title, organization, reference_no, portal_name, description, extracted_text)
    VALUES (new.rowid, new.title, new.organization, new.reference_no, new.portal_name, new.description, new.extracted_text);
  END;
`;

function hasSearchIndex(database: Database.Database): boolean {
  return Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'tenders_fts'").get());
}

/** Recreates the search index (table and triggers) and fills it from `tenders` when it is missing. Returns true if it rebuilt. */
export function ensureSearchIndex(database: Database.Database): boolean {
  if (hasSearchIndex(database)) return false;
  const hasTenders = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tenders'").get();
  if (!hasTenders) return false;
  database.exec(SEARCH_INDEX_SQL);
  database.exec(`INSERT INTO tenders_fts(tenders_fts) VALUES('rebuild');`);
  return true;
}

/** Removes the search index and its triggers (used on a private copy made for a backup). */
export function dropSearchIndex(database: Database.Database): void {
  database.exec(`
    DROP TRIGGER IF EXISTS tenders_fts_ai;
    DROP TRIGGER IF EXISTS tenders_fts_ad;
    DROP TRIGGER IF EXISTS tenders_fts_au;
    DROP TABLE IF EXISTS tenders_fts;
  `);
}
