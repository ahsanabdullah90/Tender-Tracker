/**
 * Alerts storage (docs/10 "Alerts"): each `corrigendum_logs` row is an alert with proposed field
 * changes and a decision (pending | accepted | rejected). This module reads alerts and records new
 * ones; accepting and rejecting live in alertDecisionsRepo.ts. Raw SQL only, so the ingest
 * repositories can import it without a cycle.
 */
import { db, generateRecordId, safeJsonParse } from '../connection.js';
import type { AlertChangeType, AlertFieldChange, AlertStatus, TenderAlert } from '../../../shared/alerts.js';
import type { CachedDossier } from '../../../shared/types.js';
import { isCorrigendumUrlOrLabel } from '../../../shared/documentUtils.js';
import { buildDeadlineChange, parseEarlierDeadlineReason, sameDeadlineDay } from '../../domain/alertChanges.js';
import type { CountRow } from '../rowTypes.js';

interface AlertRow {
  id: string;
  tender_id: string;
  change_type: string;
  previous_value: string | null;
  new_value: string | null;
  detected_at: string;
  status: string | null;
  decided_at: string | null;
  decision_note: string | null;
  applied_at_detection: number | null;
  proposed_changes: string | null;
  tender_title: string | null;
  portal_name: string | null;
  direct_url: string | null;
  pipeline_status: string | null;
  closing_date_formatted: string | null;
  cached_dossiers: string | null;
}

const SELECT_ALERTS = `
  SELECT c.id, c.tender_id, c.change_type, c.previous_value, c.new_value, c.detected_at, c.status,
         c.decided_at, c.decision_note, c.applied_at_detection, c.proposed_changes,
         t.title AS tender_title, t.portal_name, t.direct_url, t.pipeline_status, t.closing_date_formatted,
         t.cached_dossiers
  FROM corrigendum_logs c
  JOIN tenders t ON t.id = c.tender_id`;

function isNoticeFile(d: CachedDossier): boolean {
  return d.docType === 'corrigendum' || isCorrigendumUrlOrLabel(d.label) || isCorrigendumUrlOrLabel(d.originalName);
}

/** The tender's corrigendum / addendum files, newest first. */
export function noticeFilesOf(dossiers: CachedDossier[]): CachedDossier[] {
  return dossiers.filter(d => d && d.localPath && isNoticeFile(d)).reverse();
}

function toAlert(row: AlertRow): TenderAlert {
  const status: AlertStatus = row.status === 'accepted' || row.status === 'rejected' ? row.status : 'pending';
  return {
    id: row.id,
    tender_id: row.tender_id,
    tender_title: row.tender_title || 'Untitled tender',
    portal_name: row.portal_name || '',
    direct_url: row.direct_url || '',
    pipeline_status: row.pipeline_status || 'New Opportunity',
    closing_date_formatted: row.closing_date_formatted,
    change_type: row.change_type as AlertChangeType,
    previous_value: row.previous_value,
    new_value: row.new_value || '',
    detected_at: row.detected_at,
    status,
    decided_at: row.decided_at,
    decision_note: row.decision_note,
    applied_at_detection: row.applied_at_detection === 1,
    changes: safeJsonParse<AlertFieldChange[]>(row.proposed_changes, []),
    notice_files: noticeFilesOf(safeJsonParse<CachedDossier[]>(row.cached_dossiers, []))
  };
}

export type AlertListFilter = 'pending' | 'done' | 'all';

/** Pending alerts oldest-first would bury new ones, so every list is newest first. */
export function listAlerts(options: { status?: AlertListFilter; tenderId?: string } = {}): TenderAlert[] {
  const where: string[] = ["COALESCE(t.ingestion_status, 'ready') = 'ready'"];
  const params: string[] = [];
  const status = options.status ?? 'pending';
  if (status === 'pending') where.push("c.status = 'pending'");
  else if (status === 'done') where.push("c.status IN ('accepted', 'rejected')");
  if (options.tenderId) {
    where.push('c.tender_id = ?');
    params.push(options.tenderId);
  }
  const order = status === 'done' ? 'COALESCE(c.decided_at, c.detected_at) DESC' : 'c.detected_at DESC';
  const rows = db
    .prepare(`${SELECT_ALERTS} WHERE ${where.join(' AND ')} ORDER BY ${order}, c.id DESC LIMIT 500`)
    .all(...params) as AlertRow[];
  return rows.map(toAlert);
}

export function getAlert(id: string): TenderAlert | null {
  const row = db.prepare(`${SELECT_ALERTS} WHERE c.id = ?`).get(id) as AlertRow | undefined;
  return row ? toAlert(row) : null;
}

export function countPendingAlerts(): number {
  return (db.prepare("SELECT COUNT(*) AS c FROM corrigendum_logs WHERE status = 'pending'").get() as CountRow).c;
}

export interface NewAlertInput {
  tenderId: string;
  changeType: AlertChangeType;
  previousValue: string | null;
  newValue: string;
  changes: AlertFieldChange[];
  /** The change is already in the tender (a later deadline applied at scan time). */
  appliedAtDetection: boolean;
}

/** Writes a pending alert and marks the tender amended and unread. Call inside the caller's transaction. */
export function insertPendingAlert(input: NewAlertInput): string {
  const id = generateRecordId('corr');
  db.prepare(
    `INSERT INTO corrigendum_logs (id, tender_id, change_type, previous_value, new_value, is_acknowledged,
                                   status, proposed_changes, applied_at_detection)
     VALUES (?, ?, ?, ?, ?, 0, 'pending', ?, ?)`
  ).run(
    id,
    input.tenderId,
    input.changeType,
    input.previousValue,
    input.newValue,
    JSON.stringify(input.changes),
    input.appliedAtDetection ? 1 : 0
  );
  db.prepare('UPDATE tenders SET has_corrigendum = 1, viewed = 0 WHERE id = ?').run(input.tenderId);
  return id;
}

interface DeadlineAlertRow {
  status: string;
  proposed_changes: string | null;
}

/** Every alert of the tender: a corrigendum-file alert can propose a deadline too, whatever its type. */
function deadlineAlertsOf(tenderId: string): DeadlineAlertRow[] {
  return db
    .prepare(`SELECT status, proposed_changes FROM corrigendum_logs WHERE tender_id = ?`)
    .all(tenderId) as DeadlineAlertRow[];
}

/** A pending alert already proposes this deadline: a later scan seeing it again is not news. */
export function hasPendingDeadlineProposal(tenderId: string, newIso: string | null | undefined): boolean {
  return deadlineAlertsOf(tenderId).some(r => r.status === 'pending' && proposesDeadline(r, newIso));
}

function proposesDeadline(row: DeadlineAlertRow, newIso: string | null | undefined): boolean {
  return safeJsonParse<AlertFieldChange[]>(row.proposed_changes, []).some(
    c => c.field === 'closing_date' && sameDeadlineDay(c.new_iso, newIso)
  );
}

/** The operator already rejected this deadline for this tender: a later scan must not bring it back. */
export function isRejectedDeadline(tenderId: string, newIso: string | null | undefined): boolean {
  return deadlineAlertsOf(tenderId).some(r => r.status === 'rejected' && proposesDeadline(r, newIso));
}

/**
 * Records the alert for a "deadline moved earlier" review flag. Returns 'rejected' when the
 * operator already rejected that date (the caller then drops the flag), 'exists' when it is
 * already waiting, or 'added'.
 */
export function recordEarlierDeadlineAlert(
  tenderId: string,
  reviewReason: string | null | undefined
): 'added' | 'exists' | 'rejected' | 'skipped' {
  const parsed = parseEarlierDeadlineReason(reviewReason);
  if (!parsed) return 'skipped';
  const change = buildDeadlineChange(parsed.oldFormatted, parsed.newFormatted);
  const existing = deadlineAlertsOf(tenderId).filter(r => proposesDeadline(r, change.new_iso));
  if (existing.some(r => r.status === 'rejected')) return 'rejected';
  if (existing.some(r => r.status === 'pending')) return 'exists';
  const current = db.prepare('SELECT closing_date FROM tenders WHERE id = ?').get(tenderId) as
    { closing_date: string | null } | undefined;
  insertPendingAlert({
    tenderId,
    changeType: 'deadline_moved_earlier',
    previousValue: parsed.oldFormatted,
    newValue: parsed.newFormatted,
    changes: [change],
    appliedAtDetection: sameDeadlineDay(current?.closing_date, change.new_iso)
  });
  return 'added';
}

/** A scope corrigendum with the same text was already decided: a re-scan seeing it again is not news. */
export function hasDecidedScopeAlert(tenderId: string, description: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM corrigendum_logs
          WHERE tender_id = ? AND change_type = 'scope_revision' AND new_value = ? AND status != 'pending'`
      )
      .get(tenderId, description)
  );
}

/** Clears the tender's "amended" flag once no alert is waiting for it. */
export function clearAmendedFlagIfSettled(tenderId: string): void {
  const remaining = (
    db
      .prepare("SELECT COUNT(*) AS c FROM corrigendum_logs WHERE tender_id = ? AND status = 'pending'")
      .get(tenderId) as CountRow
  ).c;
  if (remaining === 0) db.prepare('UPDATE tenders SET has_corrigendum = 0 WHERE id = ?').run(tenderId);
}
