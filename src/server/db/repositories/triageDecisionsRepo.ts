import { db, generateRecordId, safeJsonParse } from '../connection.js';
import type { TriageDecisionRow } from '../rowTypes.js';
import { isInboxTenderStatus, isPreSubmissionStatus, type Tender } from '../../../shared/types.js';
import { sanitizePassReason, type TriageContext, type TriageSource } from '../../../shared/triageTypes.js';
import { reportIgnoredError } from '../../../shared/errors.js';
import type { TrainingDecision } from '../../domain/priorityLearner.js';
import { getProfileSetting, setProfileSetting } from './appSettingsRepo.js';

/**
 * The Inbox Track/Pass decision log (`triage_decisions`): learning data for the priority score.
 * Logging is best effort and never blocks or fails the status change it describes.
 */

export type TriageDecisionKind = 'track' | 'pass' | 'watch' | 'restore' | 'keep' | 'drop';

export interface TriageDecision {
  id: string;
  tender_id: string;
  decision: TriageDecisionKind;
  previous_status: string | null;
  new_status: string;
  decided_at: string;
  source: TriageSource;
  title: string | null;
  match_score: number | null;
  priority_score: number | null;
  domain_tracks: string[];
  matched_keywords: string[];
  portal_id: string | null;
  organization: string | null;
  days_to_deadline: number | null;
  estimated_value: string | null;
  was_top_pick: boolean;
  /** The AI fit as it was when the decision was made (null for decisions logged before v23). */
  fit_score: number | null;
  fit_reason: string | null;
  fit_checked_at: string | null;
  /** Set when Undo reversed the decision within seconds; such a decision counts for nothing. */
  undone_at: string | null;
  /** Sanitized operator reason/note when passing or dropping a tender (null for other decisions or older rows). */
  pass_reason: string | null;
}

const DAY_MS = 86_400_000;
/** The Inbox Undo toast stays up 6 s; one more second covers the round trip to the server. */
const UNDO_WINDOW_MS = 7_000;
const FIT_REASON_MAX = 240;

/**
 * Which triage decision a status change is, or null when it is not an Inbox decision (for example
 * a move between Pipeline stages). Track = an Inbox tender moved into the Pipeline; restore = a
 * Watching or Passed tender put back to New Opportunity (or a Passed one back to Watching); drop = a tracked
 * tender passed before a bid was sent (EX-1b).
 */
export function deriveTriageDecision(previous: string | null | undefined, next: string): TriageDecisionKind | null {
  if (!previous || previous === next) return null;
  if (isInboxTenderStatus(previous)) {
    if (next === 'Passed') return 'pass';
    if (next === 'Watching') return 'watch';
    if (next === 'New Opportunity') return 'restore';
    return 'track';
  }
  if (previous === 'Passed' && isInboxTenderStatus(next)) return 'restore';
  if (next === 'Passed' && isPreSubmissionStatus(previous)) return 'drop';
  return null;
}

function daysUntil(closingDate: string | null | undefined, now: number): number | null {
  if (!closingDate) return null;
  const ms = new Date(closingDate).getTime();
  return Number.isFinite(ms) ? Math.round(((ms - now) / DAY_MS) * 100) / 100 : null;
}

/**
 * Records the decision a status change made, with a snapshot of the tender as it was before the
 * change. Returns the new row id, or null when nothing was logged (not a triage decision, or the
 * write failed, which is reported and swallowed).
 */
export function recordTriageDecision(
  before: Tender,
  newStatus: string,
  context: TriageContext = {},
  now: number = Date.now()
): string | null {
  if (before.pipeline_status === 'Passed' && isPreSubmissionStatus(newStatus)) undoLatestDrop(before.id);
  const decision = deriveTriageDecision(before.pipeline_status, newStatus);
  return decision ? insertTriageDecision(before, decision, newStatus, context, now) : null;
}

/** A tracked tender deleted before a bid was sent: the reason outlives the tender (EX-1b). */
export function recordTrackedDelete(before: Tender, reason: string | null): string | null {
  if (!isPreSubmissionStatus(before.pipeline_status)) return null;
  return insertTriageDecision(before, 'drop', 'Deleted', { pass_reason: reason }, Date.now());
}

/** "Move to Inbox" on a Review tender: a sign the operator wants this kind of work (MATCH-10). */
export function recordReviewKeep(before: Tender): string | null {
  return insertTriageDecision(before, 'keep', before.pipeline_status, {}, Date.now());
}

function insertTriageDecision(
  before: Tender,
  decision: TriageDecisionKind,
  newStatus: string,
  context: TriageContext,
  now: number
): string | null {
  try {
    const id = generateRecordId('triage');
    const passReason = decision === 'pass' || decision === 'drop' ? sanitizePassReason(context.pass_reason) : null;
    db.prepare(
      `INSERT INTO triage_decisions (
         id, tender_id, decision, previous_status, new_status, source, title, match_score, priority_score,
         domain_tracks, matched_keywords, portal_id, organization, days_to_deadline, estimated_value, was_top_pick,
         fit_score, fit_reason, fit_checked_at, pass_reason, profile_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, active_profile())`
    ).run(
      id,
      before.id,
      decision,
      before.pipeline_status ?? null,
      newStatus,
      context.source ?? 'inbox',
      before.title ?? null,
      Number.isFinite(before.match_score) ? before.match_score : null,
      typeof context.priority_score === 'number' ? context.priority_score : null,
      JSON.stringify(before.domain_tracks ?? []),
      JSON.stringify(before.matched_keywords ?? []),
      before.portal_id ?? null,
      before.organization ?? null,
      daysUntil(before.closing_date, now),
      before.estimated_value ?? null,
      context.was_top_pick ? 1 : 0,
      typeof before.fit_score === 'number' ? before.fit_score : null,
      before.fit_reason ? before.fit_reason.slice(0, FIT_REASON_MAX) : null,
      before.fit_checked_at ?? null,
      passReason
    );
    if (decision === 'restore') markUndone(id, before.id, before.pipeline_status ?? null);
    return id;
  } catch (err) {
    reportIgnoredError('TriageLog', err);
    return null;
  }
}

/** SQLite CURRENT_TIMESTAMP text (UTC) to epoch ms; NaN when unreadable. */
function sqliteTimeMs(value: string): number {
  return Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
}

/**
 * A restore right after a decision that moved the tender out of that status is the Undo toast: mark that
 * decision undone so neither the disagreements list nor the priority learner counts it.
 */
function markUndone(restoreId: string, tenderId: string, restoredFrom: string | null): void {
  if (!restoredFrom) return;
  const restore = db.prepare('SELECT decided_at FROM triage_decisions WHERE id = ?').get(restoreId) as
    { decided_at: string } | undefined;
  const original = db
    .prepare(
      `SELECT id, decided_at FROM triage_decisions
       WHERE tender_id = ? AND decision != 'restore' AND undone_at IS NULL AND new_status = ?
         AND ${OWN_DECISION_SQL}
       ORDER BY decided_at DESC, rowid DESC LIMIT 1`
    )
    .get(tenderId, restoredFrom) as { id: string; decided_at: string } | undefined;
  if (!restore || !original) return;
  const gap = sqliteTimeMs(restore.decided_at) - sqliteTimeMs(original.decided_at);
  if (gap >= 0 && gap <= UNDO_WINDOW_MS) {
    db.prepare('UPDATE triage_decisions SET undone_at = ? WHERE id = ?').run(restore.decided_at, original.id);
  }
}

/** A dropped tender put back into the Pipeline is no longer dropped, however long ago that was. */
function undoLatestDrop(tenderId: string): void {
  try {
    db.prepare(
      `UPDATE triage_decisions SET undone_at = CURRENT_TIMESTAMP
       WHERE tender_id = ? AND decision = 'drop' AND undone_at IS NULL AND ${OWN_DECISION_SQL}`
    ).run(tenderId);
  } catch (err) {
    reportIgnoredError('TriageLog', err);
  }
}

/** A decision belongs to the profile that made it; an old row with none counts as the active profile's. */
const OWN_DECISION_SQL = 'COALESCE(profile_id, (SELECT id FROM profiles WHERE is_default = 1)) = active_profile()';

/** Most recent decisions first (all of them when no limit is given; the log is small and kept indefinitely). */
export function listTriageDecisions(opts: { tenderId?: string; limit?: number } = {}): TriageDecision[] {
  // The Track/Pass log is per profile (R-0): only the active profile's own decisions are listed.
  const where = `WHERE ${OWN_DECISION_SQL}${opts.tenderId ? ' AND tender_id = ?' : ''}`;
  const limit = opts.limit && opts.limit > 0 ? `LIMIT ${Math.floor(opts.limit)}` : '';
  const params = opts.tenderId ? [opts.tenderId] : [];
  const rows = db
    .prepare(`SELECT * FROM triage_decisions ${where} ORDER BY decided_at DESC, rowid DESC ${limit}`)
    .all(...params) as TriageDecisionRow[];
  return rows.map(r => ({
    ...r,
    decision: r.decision as TriageDecisionKind,
    source: r.source as TriageSource,
    domain_tracks: safeJsonParse<string[]>(r.domain_tracks, []),
    matched_keywords: safeJsonParse<string[]>(r.matched_keywords, []),
    was_top_pick: r.was_top_pick === 1,
    pass_reason: r.pass_reason ?? null
  }));
}

interface TriageTrainingRow extends TriageDecisionRow {
  tender_fit_score: number | null;
  tender_fit_sector: string | null;
  tender_fit_work_type: string | null;
}

/**
 * Decisions in chronological order joined with any saved AI fit snapshot for priority ML training. Drops are left out:
 * the tender was worth tracking, so its Track decision still stands.
 */
export function listTriageTrainingData(sinceIso?: string | null): TrainingDecision[] {
  // Learned priority is per profile: it learns only from the active profile's own Track/Pass decisions (P-4a).
  const own = 'COALESCE(td.profile_id, (SELECT id FROM profiles WHERE is_default = 1)) = active_profile()';
  const where = sinceIso
    ? `WHERE td.undone_at IS NULL AND td.decision != 'drop' AND ${own} AND td.decided_at >= ?`
    : `WHERE td.undone_at IS NULL AND td.decision != 'drop' AND ${own}`;
  const params = sinceIso ? [sinceIso] : [];
  const rows = db
    .prepare(
      `SELECT td.*, t.fit_score AS tender_fit_score, t.fit_sector AS tender_fit_sector, t.fit_work_type AS tender_fit_work_type
       FROM triage_decisions td
       LEFT JOIN tenders_ps t ON t.id = td.tender_id
       ${where}
       ORDER BY td.decided_at ASC, td.rowid ASC`
    )
    .all(...params) as TriageTrainingRow[];
  return rows.map(r => ({
    tenderId: r.tender_id,
    decision: r.decision as TrainingDecision['decision'],
    decidedAt: r.decided_at,
    matchScore: r.match_score,
    fitScore:
      typeof r.fit_score === 'number'
        ? r.fit_score
        : typeof r.tender_fit_score === 'number'
          ? r.tender_fit_score
          : null,
    fitSector: r.tender_fit_sector ?? null,
    fitWorkType: r.tender_fit_work_type ?? null,
    daysToDeadline: r.days_to_deadline,
    domainTracks: safeJsonParse<string[]>(r.domain_tracks, []),
    matchedKeywords: safeJsonParse<string[]>(r.matched_keywords, []),
    portalId: r.portal_id,
    organization: r.organization,
    estimatedValue: r.estimated_value,
    passReason: r.pass_reason ?? null
  }));
}

export function getPriorityMlSettings(): { enabled: boolean; resetAt: string | null } {
  return {
    enabled: getProfileSetting('priority_ml_enabled') !== 'false',
    resetAt: getProfileSetting('priority_ml_reset_at') || null
  };
}

export function setPriorityMlEnabled(enabled: boolean): void {
  setProfileSetting('priority_ml_enabled', enabled ? 'true' : 'false');
}

export function setPriorityMlResetAt(iso: string | null): void {
  setProfileSetting('priority_ml_reset_at', iso);
}
