import type { Tender } from '../../../shared/types';

/**
 * Priority score (0-100) for Inbox triage: how much a tender deserves attention right now.
 * Blends the keyword match score with a "bid-time window" (is there still a sensible amount of
 * time to prepare a bid?), plus small bonuses. Pure, so it can be unit-tested and later fed
 * learned weights (from the Track/Pass decision log) without changing any caller.
 */
export interface PriorityWeights {
  /** Share of the score from match_score (0-1). */
  match: number;
  /** Share of the score from the bid-time window (0-1). */
  time: number;
  bookmarkBonus: number;
  corrigendumBonus: number;
  /** Below this many days the tender is too late to bid well, so it is penalised, not boosted. */
  tooLateDays: number;
  /** Days-to-deadline range that scores best. */
  idealMinDays: number;
  idealMaxDays: number;
  /** Past idealMaxDays the time fit falls to its floor over this many days. */
  farDecayDays: number;
  farFloor: number;
  /** Time fit used when a tender has no closing date. */
  undatedTime: number;
}

export const DEFAULT_PRIORITY_WEIGHTS: Readonly<PriorityWeights> = Object.freeze({
  match: 0.6,
  time: 0.4,
  bookmarkBonus: 5,
  corrigendumBonus: 3,
  tooLateDays: 2,
  idealMinDays: 5,
  idealMaxDays: 21,
  farDecayDays: 60,
  farFloor: 0.3,
  undatedTime: 0.5
});

const DAY_MS = 86_400_000;

/** Days (fractional) until the closing date; negative once passed; null when undated or unparsable. */
export function daysToDeadline(t: Pick<Tender, 'closing_date'>, now: number): number | null {
  if (!t.closing_date) return null;
  const ms = new Date(t.closing_date).getTime();
  return Number.isFinite(ms) ? (ms - now) / DAY_MS : null;
}

/** 0-1: how good the remaining time is for preparing a bid. */
export function timeFit(days: number | null, w: PriorityWeights = DEFAULT_PRIORITY_WEIGHTS): number {
  if (days === null) return w.undatedTime;
  if (days < 0) return 0;
  if (days < w.tooLateDays) return 0.15 * (days / w.tooLateDays);
  if (days < w.idealMinDays) return 0.6 + 0.4 * ((days - w.tooLateDays) / (w.idealMinDays - w.tooLateDays));
  if (days <= w.idealMaxDays) return 1;
  const past = Math.min(1, (days - w.idealMaxDays) / w.farDecayDays);
  return 1 - past * (1 - w.farFloor);
}

export function priorityScore(
  t: Pick<Tender, 'closing_date' | 'match_score' | 'is_bookmarked' | 'has_corrigendum' | 'fit_score' | 'fit_rescued'>,
  now: number,
  w: PriorityWeights = DEFAULT_PRIORITY_WEIGHTS
): number {
  const days = daysToDeadline(t, now);
  if (days !== null && days < 0) return 0;
  const kwMatch = Math.max(0, Math.min(100, Number(t.match_score) || 0));
  const rawFit = t.fit_score;
  const hasFit = typeof rawFit === 'number' && Number.isFinite(rawFit);
  const fit = hasFit ? Math.max(0, Math.min(100, rawFit)) : 0;
  const effectiveMatch = hasFit ? (t.fit_rescued || kwMatch === 0 ? fit : 0.65 * fit + 0.35 * kwMatch) : kwMatch;
  let score = w.match * effectiveMatch + w.time * timeFit(days, w) * 100;
  if (t.is_bookmarked) score += w.bookmarkBonus;
  if (t.has_corrigendum) score += w.corrigendumBonus;
  return Math.round(Math.max(0, Math.min(100, score)));
}

/** Short reasons shown as chips on Top pick cards, most telling first. */
export function priorityReasons(
  t: Pick<
    Tender,
    'closing_date' | 'match_score' | 'domain_tracks' | 'has_corrigendum' | 'is_bookmarked' | 'fit_score' | 'fit_rescued'
  >,
  now: number
): string[] {
  const reasons: string[] = [];
  const rawFit = t.fit_score;
  if (typeof rawFit === 'number' && Number.isFinite(rawFit)) {
    reasons.push(`AI fit ${Math.round(rawFit)}`);
    if (t.fit_rescued) reasons.push('AI rescue');
  } else {
    const match = Math.round(Number(t.match_score) || 0);
    if (match > 0) reasons.push(`${match}% match`);
  }
  const days = daysToDeadline(t, now);
  if (days === null) reasons.push('No deadline');
  else if (days < 0) reasons.push('Closed');
  else if (days < 1) reasons.push('Closes today');
  else if (days < 2) reasons.push('Closes tomorrow');
  else reasons.push(`Closes in ${Math.floor(days)} days`);
  const group = t.domain_tracks?.[0];
  if (group) reasons.push(group);
  if (t.has_corrigendum) reasons.push('Amended');
  if (t.is_bookmarked) reasons.push('Bookmarked');
  return reasons.slice(0, 4);
}
