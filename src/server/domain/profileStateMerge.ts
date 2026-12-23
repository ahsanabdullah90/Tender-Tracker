import type { ProfileTenderState } from '../../shared/profiles.js';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    /* a damaged value reads as empty */
    return fallback;
  }
}

/**
 * How two copies of one tender combine when the duplicate merge folds one into the other (P1B-2), for ONE profile.
 * The result is what the kept tender's state row for that profile should hold: nothing the operator did in either
 * copy is lost, and nothing is carried across profiles.
 */
export type ProfileStateMergePatch = Partial<Omit<ProfileTenderState, 'tender_id' | 'profile_id' | 'updated_at'>>;

/** How far along a stage is. Passed beats New Opportunity (the operator decided), Watching beats Passed, the Pipeline beats all. */
const STAGE_RANK: Record<string, number> = {
  'New Opportunity': 0,
  Passed: 1,
  Watching: 2,
  'Under Review': 3,
  Planned: 4,
  'Preparing Bid': 5,
  Submitted: 6,
  Won: 7,
  Lost: 7,
  Cancelled: 7
};

const stageRank = (stage: string | null | undefined): number => STAGE_RANK[stage || 'New Opportunity'] ?? 0;
const later = (a: string | null, b: string | null): string | null => {
  if (!a || !b) return a || b || null;
  return new Date(a.includes('T') ? a : `${a.replace(' ', 'T')}Z`).getTime() >=
    new Date(b.includes('T') ? b : `${b.replace(' ', 'T')}Z`).getTime()
    ? a
    : b;
};

function union(a: string | null | undefined, b: string | null | undefined): string {
  const merged = [...safeJsonParse<string[]>(a, [])];
  for (const item of safeJsonParse<string[]>(b, [])) if (item && !merged.includes(item)) merged.push(item);
  return JSON.stringify(merged);
}

function joinNotes(a: string | null | undefined, b: string | null | undefined): string {
  const first = (a || '').trim();
  const second = (b || '').trim();
  if (!second || first.includes(second)) return first;
  if (!first || second.includes(first)) return second;
  return `${first}; ${second}`;
}

/**
 * `winner` is the kept tender's state in this profile (null when it has none), `duplicate` the removed tender's.
 * Keeps the further stage, ORs the star and the viewed flag, joins the notes, unions tracks and keywords, keeps the
 * fit result with the higher score, and the later Passed time (only while the merged stage is Passed).
 */
export function mergeProfileStatePair(
  winner: ProfileTenderState | null,
  duplicate: ProfileTenderState
): ProfileStateMergePatch {
  const w = winner;
  const stage = !w || stageRank(duplicate.stage) > stageRank(w.stage) ? duplicate.stage : w.stage;
  const dupFitWins = !w || (duplicate.fit_score ?? -1) > (w.fit_score ?? -1);
  const fit = dupFitWins ? duplicate : (w as ProfileTenderState);
  const keepEligibility = w?.eligibility_status ? w : duplicate;
  return {
    stage,
    notes: joinNotes(w?.notes, duplicate.notes),
    is_starred: w?.is_starred || duplicate.is_starred ? 1 : 0,
    viewed: w?.viewed || duplicate.viewed ? 1 : 0,
    passed_at: stage === 'Passed' ? later(w?.passed_at ?? null, duplicate.passed_at) : null,
    domain_tracks: union(w?.domain_tracks, duplicate.domain_tracks),
    matched_keywords: union(w?.matched_keywords, duplicate.matched_keywords),
    match_score: Math.max(w?.match_score ?? 0, duplicate.match_score ?? 0),
    fit_score: fit.fit_score,
    fit_reason: fit.fit_reason,
    fit_sector: fit.fit_sector,
    fit_work_type: fit.fit_work_type,
    fit_checked_at: fit.fit_checked_at,
    fit_review: fit.fit_review,
    fit_rescued: w?.fit_rescued || duplicate.fit_rescued ? 1 : 0,
    needs_review: w?.needs_review || duplicate.needs_review ? 1 : 0,
    review_reason: w?.review_reason || duplicate.review_reason || null,
    eligibility_report: keepEligibility.eligibility_report,
    eligibility_status: keepEligibility.eligibility_status,
    eligibility_checked_at: keepEligibility.eligibility_checked_at,
    gap_report: keepEligibility.gap_report
  };
}
