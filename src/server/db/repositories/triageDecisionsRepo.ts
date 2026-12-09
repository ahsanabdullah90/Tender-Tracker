import { db, generateRecordId, safeJsonParse } from '../connection.js';
import type { TriageDecisionRow } from '../rowTypes.js';
import { isInboxTenderStatus, type Tender } from '../../../shared/types.js';
import type { TriageContext, TriageSource } from '../../../shared/triageTypes.js';
import { reportIgnoredError } from '../../../shared/errors.js';

/**
 * The Inbox Track/Pass decision log (`triage_decisions`): learning data for the priority score.
 * Logging is best effort and never blocks or fails the status change it describes.
 */

export type TriageDecisionKind = 'track' | 'pass' | 'watch' | 'restore' | 'keep';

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
}

const DAY_MS = 86_400_000;

/**
 * Which triage decision a status change is, or null when it is not an Inbox decision (for example
 * a move between Pipeline stages). Track = an Inbox tender moved into the Pipeline; restore = a
 * Watching or Passed tender put back to New Opportunity (or a Passed one back to Watching).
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
  const decision = deriveTriageDecision(before.pipeline_status, newStatus);
  return decision ? insertTriageDecision(before, decision, newStatus, context, now) : null;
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
    db.prepare(
      `INSERT INTO triage_decisions (
         id, tender_id, decision, previous_status, new_status, source, title, match_score, priority_score,
         domain_tracks, matched_keywords, portal_id, organization, days_to_deadline, estimated_value, was_top_pick
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      context.was_top_pick ? 1 : 0
    );
    return id;
  } catch (err) {
    reportIgnoredError('TriageLog', err);
    return null;
  }
}

/** Most recent decisions first (all of them when no limit is given; the log is small and kept indefinitely). */
export function listTriageDecisions(opts: { tenderId?: string; limit?: number } = {}): TriageDecision[] {
  const where = opts.tenderId ? 'WHERE tender_id = ?' : '';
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
    was_top_pick: r.was_top_pick === 1
  }));
}
