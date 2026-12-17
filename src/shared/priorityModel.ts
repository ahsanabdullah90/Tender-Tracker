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
  fitSlope?: number;
  fitSectors?: Record<string, number>;
  fitWorkTypes?: Record<string, number>;
}

export const EMPTY_PRIORITY_AFFINITIES: Readonly<LearnedPriorityAffinities> = Object.freeze({
  tracks: {},
  portals: {},
  organizations: {},
  keywords: {},
  valueSlope: 0,
  fitSlope: 0,
  fitSectors: {},
  fitWorkTypes: {}
});

export interface LearnedPriorityInsight {
  kind: 'track' | 'portal' | 'organization' | 'keyword' | 'fitSector' | 'fitWorkType';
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
      | 'fit_sector'
      | 'fit_work_type'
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

export function normalizePriorityLabel(value: string | null | undefined): string {
  return (value || '').trim().replace(/\s+/g, ' ').toLowerCase();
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

type StrongestAffinityKind = 'organization' | 'track' | 'portal' | 'keyword' | 'fitSector' | 'fitWorkType';

interface LearnedAdjustment {
  total: number;
  strongestKind: StrongestAffinityKind | null;
  strongestDelta: number;
  trackDelta: number;
  portalDelta: number;
  orgDelta: number;
  kwDelta: number;
  valueDelta: number;
  fitScoreDelta: number;
  fitSectorDelta: number;
  fitWorkTypeDelta: number;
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

/** Point adjustment (-25..+25) from learned sector, portal, buyer, keyword, fit, and contract-size affinities. */
function computeLearnedAdjustment(
  t: PriorityScoreInput,
  affinities?: LearnedPriorityAffinities | null
): LearnedAdjustment {
  if (!affinities) {
    return {
      total: 0,
      strongestKind: null,
      strongestDelta: 0,
      trackDelta: 0,
      portalDelta: 0,
      orgDelta: 0,
      kwDelta: 0,
      valueDelta: 0,
      fitScoreDelta: 0,
      fitSectorDelta: 0,
      fitWorkTypeDelta: 0
    };
  }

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

  let fitScoreDelta = 0;
  if (
    typeof affinities.fitSlope === 'number' &&
    Number.isFinite(affinities.fitSlope) &&
    affinities.fitSlope !== 0 &&
    typeof t.fit_score === 'number' &&
    Number.isFinite(t.fit_score)
  ) {
    fitScoreDelta = clamp(affinities.fitSlope * clamp((clamp(t.fit_score, 0, 100) - 60) / 40, -1.5, 1), -8, 8);
  }

  const fitSectorKey = normalizePriorityLabel(t.fit_sector);
  const fitSectorDelta = clamp(
    (fitSectorKey && affinities.fitSectors ? affinities.fitSectors[fitSectorKey] : 0) || 0,
    -10,
    10
  );
  const fitWorkTypeKey = normalizePriorityLabel(t.fit_work_type);
  const fitWorkTypeDelta = clamp(
    (fitWorkTypeKey && affinities.fitWorkTypes ? affinities.fitWorkTypes[fitWorkTypeKey] : 0) || 0,
    -8,
    8
  );

  const total = clamp(
    trackDelta + portalDelta + orgDelta + kwDelta + valueDelta + fitScoreDelta + fitSectorDelta + fitWorkTypeDelta,
    -25,
    25
  );
  const candidates: Array<[StrongestAffinityKind, number]> = [
    ['organization', orgDelta],
    ['fitSector', fitSectorDelta],
    ['fitWorkType', fitWorkTypeDelta],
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
  return {
    total,
    strongestKind,
    strongestDelta,
    trackDelta,
    portalDelta,
    orgDelta,
    kwDelta,
    valueDelta,
    fitScoreDelta,
    fitSectorDelta,
    fitWorkTypeDelta
  };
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
      else if ((adj.strongestKind === 'track' || adj.strongestKind === 'fitSector') && adj.strongestDelta >= 3) {
        reasons.push('Strong sector');
      } else reasons.push('Matches your picks');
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

export interface PriorityRankingFactor {
  label: string;
  direction: 'up' | 'down' | 'neutral';
}

export interface PriorityExplanation {
  score: number;
  learned: boolean;
  factors: PriorityRankingFactor[];
  summary: string;
}

/** Plain-English explanation of why a tender ranks at its current Priority score (Option 2B). */
export function explainPriorityRanking(
  t: PriorityScoreInput,
  now: number,
  model?: PriorityModelStatus | null
): PriorityExplanation {
  const { weights, affinities } = activePriorityParams(model);
  const score = priorityScore(t, now, weights, affinities);
  const learned = Boolean(affinities);
  const factors: PriorityRankingFactor[] = [];

  if (typeof t.fit_score === 'number' && Number.isFinite(t.fit_score)) {
    const fitRounded = Math.round(t.fit_score);
    factors.push({
      label: `AI fit ${fitRounded}`,
      direction: fitRounded >= 60 ? 'up' : fitRounded < 40 ? 'down' : 'neutral'
    });
  } else {
    const matchRounded = Math.round(Number(t.match_score) || 0);
    if (matchRounded > 0) {
      factors.push({ label: `${matchRounded}% keyword match`, direction: matchRounded >= 60 ? 'up' : 'neutral' });
    }
  }

  if (affinities) {
    const adj = computeLearnedAdjustment(t, affinities);
    const driverSpecs: Array<{ delta: number; up: string; down: string }> = [
      { delta: adj.orgDelta, up: 'Buyer you often track', down: 'Buyer you usually pass' },
      {
        delta: adj.fitSectorDelta,
        up: `Strong fit sector (${t.fit_sector || 'sector'})`,
        down: `Often passed sector (${t.fit_sector || 'sector'})`
      },
      {
        delta: adj.fitWorkTypeDelta,
        up: `Preferred work type (${t.fit_work_type || 'work type'})`,
        down: `Often passed work type (${t.fit_work_type || 'work type'})`
      },
      { delta: adj.trackDelta, up: 'Strong keyword group', down: 'Often passed keyword group' },
      { delta: adj.portalDelta, up: 'Preferred portal', down: 'Lower-priority portal' },
      { delta: adj.fitScoreDelta, up: 'High AI fit boosted by history', down: 'Lower AI fit penalized' },
      { delta: adj.kwDelta, up: 'Keywords you often track', down: 'Keywords you often pass' },
      { delta: adj.valueDelta, up: 'Preferred contract size', down: 'Contract size usually passed' }
    ];
    const significant = driverSpecs
      .filter(d => Math.abs(d.delta) >= 2)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    for (const d of significant.slice(0, 2)) {
      factors.push({ label: d.delta > 0 ? d.up : d.down, direction: d.delta > 0 ? 'up' : 'down' });
    }
  }

  const days = daysToDeadline(t, now);
  if (days === null) factors.push({ label: 'No deadline stated', direction: 'neutral' });
  else if (days < 0) factors.push({ label: 'Closed', direction: 'down' });
  else if (days < weights.tooLateDays) factors.push({ label: 'Very short deadline', direction: 'down' });
  else if (days <= weights.idealMaxDays) factors.push({ label: 'Good bid window', direction: 'up' });
  else factors.push({ label: 'Far deadline', direction: 'neutral' });

  if (t.is_bookmarked) factors.push({ label: 'Bookmarked', direction: 'up' });
  if (t.has_corrigendum) factors.push({ label: 'Amended', direction: 'up' });

  const top = factors.slice(0, 3);
  const summary =
    top.length > 0 ? `Priority ${score}/100 — ${top.map(f => f.label).join(' · ')}` : `Priority ${score}/100`;
  return { score, learned, factors: top, summary };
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
