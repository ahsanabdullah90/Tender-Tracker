import { parseEstimatedValueToPkr } from './currency.js';
import type { Tender } from './types.js';

/**
 * Priority score (0-100) for Inbox triage: blends keyword/AI match with a bid-time window,
 * small bonuses, and optional learned affinities from the operator's Track/Pass decision log.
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

export interface LearnedPriorityAffinities {
  tracks: Record<string, number>;
  portals: Record<string, number>;
  organizations: Record<string, number>;
  keywords: Record<string, number>;
  valueSlope: number;
}

export const EMPTY_PRIORITY_AFFINITIES: Readonly<LearnedPriorityAffinities> = Object.freeze({
  tracks: {},
  portals: {},
  organizations: {},
  keywords: {},
  valueSlope: 0
});

export interface LearnedPriorityInsight {
  kind: 'track' | 'portal' | 'organization' | 'keyword';
  key: string;
  label: string;
  delta: number;
  positives: number;
  negatives: number;
}

export interface PriorityModelStatus {
  enabled: boolean;
  active: boolean;
  confidence: number;
  minSamples: number;
  minPerClass: number;
  totalDecisions: number;
  positiveDecisions: number;
  negativeDecisions: number;
  cvAccuracy: number | null;
  cvAuc: number | null;
  trainedAt: string;
  resetAt: string | null;
  weights: PriorityWeights;
  affinities: LearnedPriorityAffinities;
  topBoosts: LearnedPriorityInsight[];
  topPenalties: LearnedPriorityInsight[];
}

export type PriorityScoreInput = Pick<Tender, 'closing_date' | 'match_score' | 'is_bookmarked' | 'has_corrigendum'> &
  Partial<
    Pick<
      Tender,
      | 'fit_score'
      | 'fit_rescued'
      | 'domain_tracks'
      | 'portal_id'
      | 'organization'
      | 'matched_keywords'
      | 'estimated_value'
    >
  >;

const DAY_MS = 86_400_000;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function normalizePriorityOrg(name: string | null | undefined): string {
  return (name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

export function normalizePriorityKeyword(keyword: string): string {
  return (keyword || '')
    .replace(/^✨\s*/u, '')
    .trim()
    .toLowerCase();
}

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

export interface LearnedAdjustment {
  total: number;
  strongestKind: 'organization' | 'track' | 'portal' | 'keyword' | null;
  strongestDelta: number;
}

function meanMatched(items: readonly string[] | undefined, map: Record<string, number>, norm: (s: string) => string) {
  if (!items || items.length === 0) return 0;
  let sum = 0;
  let count = 0;
  for (const raw of items) {
    const val = map[norm(raw)];
    if (typeof val === 'number' && Number.isFinite(val)) {
      sum += val;
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

/** Point adjustment (-22..+22) from learned sector, portal, buyer, keyword, and contract-size affinities. */
export function computeLearnedAdjustment(
  t: PriorityScoreInput,
  affinities?: LearnedPriorityAffinities | null
): LearnedAdjustment {
  if (!affinities) return { total: 0, strongestKind: null, strongestDelta: 0 };

  const trackDelta = clamp(
    meanMatched(t.domain_tracks, affinities.tracks, s => s),
    -12,
    12
  );
  const portalDelta = clamp((t.portal_id ? affinities.portals[t.portal_id] : 0) || 0, -10, 10);
  const orgKey = normalizePriorityOrg(t.organization);
  const orgDelta = clamp((orgKey ? affinities.organizations[orgKey] : 0) || 0, -12, 12);
  const kwDelta = clamp(meanMatched(t.matched_keywords, affinities.keywords, normalizePriorityKeyword), -8, 8);

  let valueDelta = 0;
  if (affinities.valueSlope && t.estimated_value) {
    const pkr = parseEstimatedValueToPkr(t.estimated_value);
    if (pkr && pkr > 0) {
      valueDelta = clamp(affinities.valueSlope * clamp(Math.log10(pkr / 50_000_000), -2, 2), -6, 6);
    }
  }

  const total = clamp(trackDelta + portalDelta + orgDelta + kwDelta + valueDelta, -22, 22);
  const candidates: Array<['organization' | 'track' | 'portal' | 'keyword', number]> = [
    ['organization', orgDelta],
    ['track', trackDelta],
    ['portal', portalDelta],
    ['keyword', kwDelta]
  ];
  let strongestKind: LearnedAdjustment['strongestKind'] = null;
  let strongestDelta = 0;
  for (const [kind, d] of candidates) {
    if (d > strongestDelta) {
      strongestKind = kind;
      strongestDelta = d;
    }
  }
  return { total, strongestKind, strongestDelta };
}

export function priorityScore(
  t: PriorityScoreInput,
  now: number,
  w: PriorityWeights = DEFAULT_PRIORITY_WEIGHTS,
  affinities?: LearnedPriorityAffinities | null
): number {
  const days = daysToDeadline(t, now);
  if (days !== null && days < 0) return 0;
  const kwMatch = clamp(Number(t.match_score) || 0, 0, 100);
  const rawFit = t.fit_score;
  const hasFit = typeof rawFit === 'number' && Number.isFinite(rawFit);
  const fit = hasFit ? clamp(rawFit, 0, 100) : 0;
  const effectiveMatch = hasFit ? (t.fit_rescued || kwMatch === 0 ? fit : 0.65 * fit + 0.35 * kwMatch) : kwMatch;
  let score = w.match * effectiveMatch + w.time * timeFit(days, w) * 100;
  if (t.is_bookmarked) score += w.bookmarkBonus;
  if (t.has_corrigendum) score += w.corrigendumBonus;
  if (affinities) score += computeLearnedAdjustment(t, affinities).total;
  return Math.round(clamp(score, 0, 100));
}

/** Short reasons shown as chips on Top pick cards, most telling first. */
export function priorityReasons(
  t: PriorityScoreInput,
  now: number,
  affinities?: LearnedPriorityAffinities | null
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
  if (affinities) {
    const adj = computeLearnedAdjustment(t, affinities);
    if (adj.total >= 5) {
      if (adj.strongestKind === 'organization' && adj.strongestDelta >= 3) reasons.push('Preferred buyer');
      else if (adj.strongestKind === 'track' && adj.strongestDelta >= 3) reasons.push('Strong sector');
      else reasons.push('Matches your picks');
    }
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

/** Extracts active weights and affinities when the learned model is enabled and ready. */
export function activePriorityParams(model?: PriorityModelStatus | null): {
  weights: PriorityWeights;
  affinities: LearnedPriorityAffinities | null;
} {
  return model?.active
    ? { weights: model.weights, affinities: model.affinities }
    : { weights: DEFAULT_PRIORITY_WEIGHTS, affinities: null };
}
