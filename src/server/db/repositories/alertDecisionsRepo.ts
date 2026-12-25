/**
 * Accepting and rejecting an alert (docs/10 "Alerts"). Accepting writes the proposed changes into
 * the tender in one transaction; rejecting leaves the tender as it is, or restores the previous
 * deadline when a later one was already applied at scan time. The decided alert stays as the
 * tender's change history (what changed, when, and that you decided it).
 */
import { db } from '../connection.js';
import { confirmTenderDate } from './dateReadingsRepo.js';
import {
  isWritableAlertField,
  type AlertChangeDecision,
  type AlertFieldChange,
  type TenderAlert
} from '../../../shared/alerts.js';
import { normalizeExtractedDate } from '../../domain/dateParser.js';
import { formatClosingDate } from '../../domain/dateTimeResolvers.js';
import { normalizeReferenceNo } from '../../domain/referenceNo.js';
import { sameDeadlineDay } from '../../domain/alertChanges.js';
import { markProposalDraftsStale } from './proposalsRepo.js';
import { clearAmendedFlagIfSettled, getAlert } from './alertsRepo.js';

export class AlertDecisionError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
    this.name = 'AlertDecisionError';
  }
}

export interface AlertDecisionResult {
  alert: TenderAlert;
  /** An addendum or new documents: the notice and the AI results of the tender should be refreshed. */
  needsDocumentRefresh: boolean;
}

interface TenderStateRow {
  closing_date: string | null;
  review_reason: string | null;
}

/** Review flags that a decided deadline answers. */
function isDeadlineReview(reason: string | null): boolean {
  return Boolean(
    reason && (reason.startsWith('deadline_moved_earlier') || reason.startsWith('uncertain_past_deadline'))
  );
}

function loadPending(id: string): { alert: TenderAlert; tender: TenderStateRow } {
  const alert = getAlert(id);
  if (!alert) throw new AlertDecisionError('Alert not found', 404);
  if (alert.status !== 'pending') throw new AlertDecisionError('This alert was already decided.', 409);
  const tender = db
    .prepare('SELECT closing_date, review_reason FROM tenders_ps AS tenders WHERE id = ?')
    .get(alert.tender_id) as TenderStateRow | undefined;
  if (!tender) throw new AlertDecisionError('Tender not found', 404);
  return { alert, tender };
}

function writeDeadline(tenderId: string, iso: string, formatted: string, source: string): void {
  db.prepare(
    `UPDATE tenders SET closing_date = ?, closing_date_formatted = ?, deadline_source = ?, deadline_confidence = 'high',
       updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).run(iso, formatted, source, tenderId);
}

function clearDeadlineReview(tenderId: string, tender: TenderStateRow): void {
  if (!isDeadlineReview(tender.review_reason)) return;
  db.prepare('UPDATE tenders_ps SET needs_review = 0, review_reason = NULL WHERE id = ?').run(tenderId);
}

/** Writes one accepted line into the tender and returns it as decided. */
function applyChange(
  alert: TenderAlert,
  tender: TenderStateRow,
  change: AlertFieldChange,
  edited: string | undefined
): AlertFieldChange {
  const raw = edited?.trim() || change.new_value;
  if (change.field === 'closing_date') {
    const iso = edited?.trim() ? normalizeExtractedDate(raw) : (change.new_iso ?? normalizeExtractedDate(raw));
    if (!iso) {
      throw new AlertDecisionError(`Could not read the date "${raw}". Write it like 20 Dec 2026, 11:00 AM.`, 400);
    }
    const formatted = formatClosingDate(iso);
    // The corrigendum is the strongest deadline source: reading the original RFP later cannot undo it.
    writeDeadline(alert.tender_id, iso, formatted, 'corrigendum_doc');
    clearDeadlineReview(alert.tender_id, tender);
    return { ...change, applied: true, accepted_value: formatted };
  }
  if (isWritableAlertField(change.field)) {
    if (change.field === 'reference_no') {
      db.prepare(
        'UPDATE tenders SET reference_no = ?, reference_norm = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
      ).run(raw, normalizeReferenceNo(raw), alert.tender_id);
    } else {
      db.prepare('UPDATE tenders SET estimated_value = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
        raw,
        alert.tender_id
      );
    }
  }
  // A field the tender has no column for (bid opening, pre-bid meeting) is kept in the history only.
  return { ...change, applied: true, accepted_value: raw };
}

function saveDecision(alert: TenderAlert, status: 'accepted' | 'rejected', note: string, changes: AlertFieldChange[]) {
  db.prepare(
    `UPDATE corrigendum_logs SET status = ?, is_acknowledged = 1, decided_at = CURRENT_TIMESTAMP, decision_note = ?,
       proposed_changes = ? WHERE id = ?`
  ).run(status, note, JSON.stringify(changes), alert.id);
  clearAmendedFlagIfSettled(alert.tender_id);
}

const needsRefresh = (alert: TenderAlert) =>
  alert.change_type === 'scope_revision' || alert.change_type === 'attachment_update';

/**
 * Accepts an alert. `decisions` may correct a line's value (Edit) or untick it (`apply: false`).
 * Throws AlertDecisionError (400 bad date, 404, 409 already decided); nothing is written then.
 */
export function acceptAlert(id: string, decisions: AlertChangeDecision[] = []): AlertDecisionResult {
  const run = db.transaction((): AlertDecisionResult => {
    const { alert, tender } = loadPending(id);
    const decided: AlertFieldChange[] = [];
    const lines: string[] = [];
    for (const change of alert.changes) {
      const decision = decisions.find(d => d.field === change.field);
      if (decision?.apply === false) {
        decided.push({ ...change, applied: false });
        continue;
      }
      const done = applyChange(alert, tender, change, decision?.value);
      decided.push(done);
      lines.push(`${change.label}: ${change.old_value ?? 'not set'} → ${done.accepted_value}`);
    }
    // Deciding the alert settles its date too, also when that line was left unticked (UP-6).
    if (alert.changes.some(c => c.field === 'closing_date')) confirmTenderDate(alert.tender_id);
    const refresh = needsRefresh(alert);
    if (refresh) lines.push('notice added to the documents; summary, fit and forms refresh in the background');
    const note = lines.length ? `Accepted by you. ${lines.join('; ')}.` : 'Accepted by you.';
    if (lines.length) markProposalDraftsStale(alert.tender_id, `Alert accepted: ${lines.join('; ').slice(0, 160)}`);
    saveDecision(alert, 'accepted', note, decided);
    return { alert: getAlert(id)!, needsDocumentRefresh: refresh };
  });
  return run();
}

/**
 * Rejects an alert. The tender is not changed, except that a later deadline already applied at
 * scan time is put back to the previous one. A rejected deadline is not proposed again.
 */
export function rejectAlert(id: string): TenderAlert {
  const run = db.transaction((): TenderAlert => {
    const { alert, tender } = loadPending(id);
    let note = 'Rejected by you. The tender was left unchanged.';
    const deadline = alert.changes.find(c => c.field === 'closing_date');
    if (deadline) {
      const stillApplied = sameDeadlineDay(tender.closing_date, deadline.new_iso);
      if (stillApplied && deadline.old_iso) {
        const formatted = deadline.old_value || formatClosingDate(deadline.old_iso);
        writeDeadline(alert.tender_id, deadline.old_iso, formatted, 'manual');
        note = `Rejected by you. Previous deadline restored: ${formatted}.`;
      }
      clearDeadlineReview(alert.tender_id, tender);
      confirmTenderDate(alert.tender_id);
    }
    saveDecision(
      alert,
      'rejected',
      note,
      alert.changes.map(c => ({ ...c, applied: false }))
    );
    return getAlert(id)!;
  });
  return run();
}
