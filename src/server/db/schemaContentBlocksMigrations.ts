import type { Migration } from './migrations.js';

/**
 * Schema migration (S4, approved text library): the `content_blocks` table. One row is one reusable piece of
 * proposal wording (a firm background, a methodology, a quality plan). Additive: nothing is copied from the
 * existing Vault cards. A block is offered to the drafting only once the operator has approved it.
 */
export const CONTENT_BLOCK_MIGRATIONS: readonly Migration[] = [
  {
    version: 35,
    name: 'content_blocks_library',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS content_blocks (
          id TEXT PRIMARY KEY,
          company_id TEXT DEFAULT NULL REFERENCES companies(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          section_type TEXT NOT NULL DEFAULT 'other',
          sector TEXT DEFAULT NULL,
          buyer TEXT DEFAULT NULL,
          approved_by TEXT DEFAULT NULL,
          approved_at TEXT DEFAULT NULL,
          last_used_at TEXT DEFAULT NULL,
          use_count INTEGER NOT NULL DEFAULT 0,
          source_draft_id TEXT DEFAULT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_content_blocks_approved ON content_blocks(approved_at);
      `);
    }
  }
];
