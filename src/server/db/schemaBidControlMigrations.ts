import type { Migration } from './migrations.js';

export const BID_CONTROL_MIGRATIONS: readonly Migration[] = [
  {
    version: 24,
    name: 'bid_checklist_and_milestones',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS tender_checklist_items (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL,
          category TEXT NOT NULL,
          title TEXT NOT NULL,
          source_ref TEXT,
          status TEXT NOT NULL DEFAULT 'needed',
          linked_file TEXT,
          due_at TEXT,
          sort_order INTEGER DEFAULT 0,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(tender_id) REFERENCES tenders(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_checklist_tender ON tender_checklist_items(tender_id, sort_order);

        CREATE TABLE IF NOT EXISTS tender_milestones (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          due_at TEXT NOT NULL,
          location_or_note TEXT,
          source TEXT NOT NULL DEFAULT 'auto',
          completed_at TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(tender_id) REFERENCES tenders(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_milestones_tender ON tender_milestones(tender_id, due_at);
        CREATE INDEX IF NOT EXISTS idx_milestones_due ON tender_milestones(due_at);
      `);
    }
  }
];
