import type Database from 'better-sqlite3';
import type { Migration } from './migrations.js';
import { addColumnIfMissing } from './migrations.js';
import { generateRecordId } from './connection.js';
import { buildDeadlineChange, parseEarlierDeadlineReason, sameDeadlineDay } from '../domain/alertChanges.js';

interface LegacyLogRow {
  id: string;
  change_type: string;
  previous_value: string | null;
  new_value: string | null;
}

/**
 * Turns the existing corrigendum logs into alerts: unacknowledged ones become pending, acknowledged
 * ones accepted (done). A logged deadline extension was already written into the tender, so it is a
 * "confirm" alert with its proposed deadline change.
 */
export function backfillAlertsFromCorrigendumLogs(database: Database.Database): void {
  database
    .prepare(
      `UPDATE corrigendum_logs
         SET status = CASE WHEN is_acknowledged = 1 THEN 'accepted' ELSE 'pending' END,
             decided_at = CASE WHEN is_acknowledged = 1 THEN detected_at ELSE NULL END`
    )
    .run();
  const rows = database
    .prepare(
      `SELECT id, change_type, previous_value, new_value FROM corrigendum_logs
        WHERE change_type = 'deadline_extension' AND (proposed_changes IS NULL OR proposed_changes = '[]')`
    )
    .all() as LegacyLogRow[];
  const save = database.prepare(
    `UPDATE corrigendum_logs SET proposed_changes = ?, applied_at_detection = 1 WHERE id = ?`
  );
  for (const row of rows) {
    if (!row.new_value) continue;
    save.run(JSON.stringify([buildDeadlineChange(row.previous_value, row.new_value)]), row.id);
  }
}

interface FlaggedTenderRow {
  id: string;
  closing_date: string | null;
  review_reason: string | null;
}

/**
 * A tender flagged because a re-scan or corrigendum showed an earlier deadline had no log row; it
 * gets a pending alert proposing the earlier date.
 */
export function backfillEarlierDeadlineAlerts(database: Database.Database): number {
  const rows = database
    .prepare(
      `SELECT id, closing_date, review_reason FROM tenders
        WHERE needs_review = 1 AND review_reason LIKE 'deadline_moved_earlier:%'
          AND NOT EXISTS (SELECT 1 FROM corrigendum_logs c
                           WHERE c.tender_id = tenders.id AND c.change_type = 'deadline_moved_earlier')`
    )
    .all() as FlaggedTenderRow[];
  const insert = database.prepare(
    `INSERT INTO corrigendum_logs (id, tender_id, change_type, previous_value, new_value, is_acknowledged,
                                   status, proposed_changes, applied_at_detection)
     VALUES (?, ?, 'deadline_moved_earlier', ?, ?, 0, 'pending', ?, ?)`
  );
  let added = 0;
  for (const row of rows) {
    const parsed = parseEarlierDeadlineReason(row.review_reason);
    if (!parsed) continue;
    const change = buildDeadlineChange(parsed.oldFormatted, parsed.newFormatted);
    const applied = sameDeadlineDay(row.closing_date, change.new_iso) ? 1 : 0;
    insert.run(
      generateRecordId('corr'),
      row.id,
      parsed.oldFormatted,
      parsed.newFormatted,
      JSON.stringify([change]),
      applied
    );
    database.prepare('UPDATE tenders SET has_corrigendum = 1 WHERE id = ?').run(row.id);
    added++;
  }
  return added;
}

/** Schema migration v19 (2026-12-11): Alerts, a decision and proposed field changes on each corrigendum log. */
export const ALERT_MIGRATIONS: readonly Migration[] = [
  {
    version: 19,
    name: 'alerts_proposed_changes',
    up: database => {
      addColumnIfMissing(database, 'corrigendum_logs', 'status', "TEXT DEFAULT 'pending'");
      addColumnIfMissing(database, 'corrigendum_logs', 'proposed_changes', "TEXT DEFAULT '[]'");
      addColumnIfMissing(database, 'corrigendum_logs', 'applied_at_detection', 'INTEGER DEFAULT 0');
      addColumnIfMissing(database, 'corrigendum_logs', 'decided_at', 'TEXT');
      addColumnIfMissing(database, 'corrigendum_logs', 'decision_note', 'TEXT');
      database.exec('CREATE INDEX IF NOT EXISTS idx_corrigendum_logs_status ON corrigendum_logs(status, detected_at)');
      backfillAlertsFromCorrigendumLogs(database);
      backfillEarlierDeadlineAlerts(database);
    }
  }
];
