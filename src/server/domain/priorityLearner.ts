import { parseEstimatedValueToPkr } from '../../shared/currency.js';
import { isOperationalPassReason } from '../../shared/triageTypes.js';
import {
  DEFAULT_PRIORITY_WEIGHTS,
  EMPTY_PRIORITY_AFFINITIES,
  normalizePriorityKeyword,
  normalizePriorityLabel,
  normalizePriorityOrg,
  priorityScore,
  timeFit,
  type LearnedPriorityAffinities,
  type LearnedPriorityInsight,
  type PriorityModelStatus,
  type PriorityWeights
} from '../../shared/priorityModel.js';

export interface TrainingDecision {
  tenderId: string;
  decision: 'track' | 'pass' | 'watch' | 'restore' | 'keep';
  decidedAt: string;
  matchScore: number | null;
  fitScore: number | null;
  fitSector?: string | null;
  fitWorkType?: string | null;
  daysToDeadline: number | null;
  domainTracks: string[];
  matchedKeywords: string[];
  portalId: string | null;
  organization: string | null;
  estimatedValue: string | null;
  passReason?: string | null;
}

export const MIN_DECISIONS_FOR_LEARNING = 10;
const MIN_PER_CLASS_FOR_LEARNING = 3;
const FULL_CONFIDENCE_EFFECTIVE_N = 50;
const RECENCY_HALF_LIFE_DAYS = 180;

const DAY_MS = 86_400_000;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const round2 = (v: number) => Math.round(v * 100) / 100;
const round1 = (v: number) => Math.round(v * 10) / 10;

interface PreparedSample {
  d: TrainingDecision;
  y: 0 | 1;
  sampleWeight: number;
  x: [number, number, number, number, number];
}

function labelWeight(decision: TrainingDecision['decision']): { y: 0 | 1; lw: number } | null {
  if (decision === 'track') return { y: 1, lw: 1 };
  if (decision === 'keep') return { y: 1, lw: 0.75 };
  if (decision === 'watch') return { y: 1, lw: 0.5 };
  if (decision === 'pass') return { y: 0, lw: 1 };
  return null;
}

function prepareSamples(
  decisions: readonly TrainingDecision[],
  resetAt: string | null,
  nowMs: number
): PreparedSample[] {
  const resetMs = resetAt ? Date.parse(resetAt) : Number.NaN;
  const byTender = new Map<string, { d: TrainingDecision; ms: number; order: number }>();

  decisions.forEach((d, idx) => {
    if (!labelWeight(d.decision)) return;
    const ms = Date.parse(d.decidedAt);
    if (Number.isFinite(resetMs) && Number.isFinite(ms) && ms < resetMs) return;
    const prev = byTender.get(d.tenderId);
    const curMs = Number.isFinite(ms) ? ms : 0;
    if (!prev || curMs > prev.ms || (curMs === prev.ms && idx > prev.order)) {
      byTender.set(d.tenderId, { d, ms: curMs, order: idx });
    }
  });

  const out: PreparedSample[] = [];
  for (const { d, ms } of byTender.values()) {
    const lbl = labelWeight(d.decision);
    if (!lbl || (d.decision === 'pass' && isOperationalPassReason(d.passReason))) continue;
    const ageDays = ms > 0 ? Math.max(0, (nowMs - ms) / DAY_MS) : 0;
    const recency = clamp(Math.pow(0.5, ageDays / RECENCY_HALF_LIFE_DAYS), 0.25, 1);
    const kw = d.matchScore ?? null;
    const effMatch =
      d.fitScore !== null && Number.isFinite(d.fitScore)
        ? kw && kw > 0
          ? 0.65 * d.fitScore + 0.35 * kw
          : d.fitScore
        : (kw ?? 50);
    const xMatch = clamp(effMatch, 0, 100) / 100 - 0.5;
    const xTime = timeFit(d.daysToDeadline, DEFAULT_PRIORITY_WEIGHTS) - 0.5;
    const xUndated = d.daysToDeadline === null ? 1 : 0;
    const pkr = parseEstimatedValueToPkr(d.estimatedValue);
    const xLogVal = pkr && pkr > 0 ? clamp(Math.log10(pkr / 50_000_000), -2, 2) / 2 : 0;
    const xFit =
      d.fitScore !== null && Number.isFinite(d.fitScore) ? clamp((clamp(d.fitScore, 0, 100) - 60) / 40, -1.5, 1) : 0;
    out.push({
      d,
      y: lbl.y,
      sampleWeight: lbl.lw * recency,
      x: [xMatch, xTime, xUndated, xLogVal, xFit]
    });
  }
  return out;
}

function fitContinuousWeights(
  samples: readonly PreparedSample[],
  confidence: number
): { weights: PriorityWeights; valueSlope: number; fitSlope: number } {
  let posW = 0;
  let negW = 0;
  let fitCount = 0;
  for (const s of samples) {
    if (s.y === 1) posW += s.sampleWeight;
    else negW += s.sampleWeight;
    if (s.d.fitScore !== null && Number.isFinite(s.d.fitScore)) fitCount++;
  }
  const totalW = posW + negW;
  const posScale = posW > 0 ? totalW / (2 * posW) : 1;
  const negScale = negW > 0 ? totalW / (2 * negW) : 1;

  // L2-regularized logistic regression over [xMatch, xTime, xUndated, xLogVal, xFit]
  let bias = 0;
  const beta = [0, 0, 0, 0, 0];
  const lr = 0.25;
  const lambda = 1.5;

  for (let iter = 0; iter < 200; iter++) {
    let gBias = 0;
    const gBeta = [0, 0, 0, 0, 0];
    for (const s of samples) {
      const w = s.sampleWeight * (s.y === 1 ? posScale : negScale);
      const z = clamp(
        bias + beta[0] * s.x[0] + beta[1] * s.x[1] + beta[2] * s.x[2] + beta[3] * s.x[3] + beta[4] * s.x[4],
        -20,
        20
      );
      const p = 1 / (1 + Math.exp(-z));
      const err = (p - s.y) * w;
      gBias += err;
      for (let j = 0; j < 5; j++) gBeta[j] += err * s.x[j];
    }
    const norm = Math.max(1, totalW);
    bias -= lr * (gBias / norm);
    for (let j = 0; j < 5; j++) {
      beta[j] -= lr * (gBeta[j] / norm + (lambda * beta[j]) / norm);
    }
  }

  const wMatchPos = Math.max(0.15, beta[0] + 0.6);
  const wTimePos = Math.max(0.1, beta[1] + 0.4);
  const learnedMatch = clamp(wMatchPos / (wMatchPos + wTimePos), 0.3, 0.85);
  const match = round2(DEFAULT_PRIORITY_WEIGHTS.match * (1 - confidence) + learnedMatch * confidence);
  const time = round2(1 - match);
  const learnedUndated = clamp(DEFAULT_PRIORITY_WEIGHTS.undatedTime + beta[2] * 0.12, 0.2, 0.8);
  const undatedTime = round2(DEFAULT_PRIORITY_WEIGHTS.undatedTime * (1 - confidence) + learnedUndated * confidence);

  let idealMinDays = DEFAULT_PRIORITY_WEIGHTS.idealMinDays;
  let idealMaxDays = DEFAULT_PRIORITY_WEIGHTS.idealMaxDays;
  const posDays = samples
    .filter(s => s.y === 1 && s.d.daysToDeadline !== null && s.d.daysToDeadline >= 0)
    .map(s => s.d.daysToDeadline as number)
    .sort((a, b) => a - b);
  if (posDays.length >= 6) {
    const q25 = posDays[Math.floor(posDays.length * 0.25)];
    const q75 = posDays[Math.floor(posDays.length * 0.75)];
    const targetMin = clamp(q25, 3, 12);
    const targetMax = clamp(q75, Math.max(targetMin + 5, 14), 45);
    idealMinDays = round1(DEFAULT_PRIORITY_WEIGHTS.idealMinDays * (1 - confidence) + targetMin * confidence);
    idealMaxDays = round1(DEFAULT_PRIORITY_WEIGHTS.idealMaxDays * (1 - confidence) + targetMax * confidence);
  }

  const fitSlope = fitCount >= 10 ? round2(clamp(beta[4] * 3, -8, 8) * Math.min(1, fitCount / 30) * confidence) : 0;

  return {
    weights: {
      ...DEFAULT_PRIORITY_WEIGHTS,
      match,
      time,
      undatedTime,
      idealMinDays,
      idealMaxDays
    },
    valueSlope: round2(clamp(beta[3] * 2.5, -6, 6) * confidence),
    fitSlope
  };
}

interface BucketStats {
  label: string;
  posW: number;
  negW: number;
  positives: number;
  negatives: number;
}

function fitGroupAffinities(
  samples: readonly PreparedSample[],
  p0: number,
  confidence: number,
  kind: LearnedPriorityInsight['kind'],
  spec: { priorM: number; scale: number; cap: number; minCount: number },
  extract: (d: TrainingDecision) => Array<{ key: string; label: string }>
): { map: Record<string, number>; insights: LearnedPriorityInsight[] } {
  const buckets = new Map<string, BucketStats>();
  for (const s of samples) {
    const seen = new Set<string>();
    for (const item of extract(s.d)) {
      if (!item.key || seen.has(item.key)) continue;
      seen.add(item.key);
      let b = buckets.get(item.key);
      if (!b) {
        b = { label: item.label, posW: 0, negW: 0, positives: 0, negatives: 0 };
        buckets.set(item.key, b);
      }
      if (s.y === 1) {
        b.posW += s.sampleWeight;
        b.positives++;
      } else {
        b.negW += s.sampleWeight;
        b.negatives++;
      }
    }
  }

  const baseLogit = Math.log(p0 / (1 - p0));
  const map: Record<string, number> = {};
  const insights: LearnedPriorityInsight[] = [];
  for (const [key, b] of buckets.entries()) {
    if (b.positives + b.negatives < spec.minCount) continue;
    const rate = clamp((b.posW + spec.priorM * p0) / (b.posW + b.negW + spec.priorM), 0.02, 0.98);
    const rawDelta = (Math.log(rate / (1 - rate)) - baseLogit) * spec.scale;
    const delta = round1(clamp(rawDelta, -spec.cap, spec.cap) * confidence);
    if (Math.abs(delta) < 0.5) continue;
    map[key] = delta;
    insights.push({ kind, key, label: b.label, delta, positives: b.positives, negatives: b.negatives });
  }
  return { map, insights };
}

function fitModelFromSamples(
  samples: readonly PreparedSample[],
  confidence: number
): {
  weights: PriorityWeights;
  affinities: LearnedPriorityAffinities;
  insights: LearnedPriorityInsight[];
} {
  let posW = 0;
  let negW = 0;
  for (const s of samples) {
    if (s.y === 1) posW += s.sampleWeight;
    else negW += s.sampleWeight;
  }
  const p0 = clamp(posW / Math.max(1e-6, posW + negW), 0.05, 0.95);
  const { weights, valueSlope, fitSlope } = fitContinuousWeights(samples, confidence);

  const tracks = fitGroupAffinities(
    samples,
    p0,
    confidence,
    'track',
    { priorM: 5, scale: 6, cap: 12, minCount: 2 },
    d => d.domainTracks.map(t => ({ key: t, label: t }))
  );
  const portals = fitGroupAffinities(
    samples,
    p0,
    confidence,
    'portal',
    { priorM: 6, scale: 5, cap: 10, minCount: 3 },
    d => (d.portalId ? [{ key: d.portalId, label: d.portalId }] : [])
  );
  const orgs = fitGroupAffinities(
    samples,
    p0,
    confidence,
    'organization',
    { priorM: 4, scale: 7, cap: 12, minCount: 2 },
    d => {
      const k = normalizePriorityOrg(d.organization);
      return k ? [{ key: k, label: (d.organization || '').trim() || k }] : [];
    }
  );
  const keywords = fitGroupAffinities(
    samples,
    p0,
    confidence,
    'keyword',
    { priorM: 6, scale: 4, cap: 8, minCount: 3 },
    d =>
      d.matchedKeywords
        .map(kw => ({ key: normalizePriorityKeyword(kw), label: kw.replace(/^✨\s*/u, '').trim() }))
        .filter(x => Boolean(x.key))
  );
  const fitSectors = fitGroupAffinities(
    samples,
    p0,
    confidence,
    'fitSector',
    { priorM: 5, scale: 6, cap: 10, minCount: 3 },
    d => {
      const k = normalizePriorityLabel(d.fitSector);
      return k ? [{ key: k, label: (d.fitSector || '').trim() }] : [];
    }
  );
  const fitWorkTypes = fitGroupAffinities(
    samples,
    p0,
    confidence,
    'fitWorkType',
    { priorM: 5, scale: 5, cap: 8, minCount: 3 },
    d => {
      const k = normalizePriorityLabel(d.fitWorkType);
      return k ? [{ key: k, label: (d.fitWorkType || '').trim() }] : [];
    }
  );

  return {
    weights,
    affinities: {
      tracks: tracks.map,
      portals: portals.map,
      organizations: orgs.map,
      keywords: keywords.map,
      valueSlope,
      fitSlope,
      fitSectors: fitSectors.map,
      fitWorkTypes: fitWorkTypes.map
    },
    insights: [
      ...tracks.insights,
      ...portals.insights,
      ...orgs.insights,
      ...keywords.insights,
      ...fitSectors.insights,
      ...fitWorkTypes.insights
    ]
  };
}

function crossValidate(samples: readonly PreparedSample[], nowMs: number): { cvAccuracy: number; cvAuc: number } {
  const folds: PreparedSample[][] = [[], [], [], [], []];
  let posIdx = 0;
  let negIdx = 0;
  for (const s of samples) {
    const f = s.y === 1 ? posIdx++ % 5 : negIdx++ % 5;
    folds[f].push(s);
  }

  const posScores: number[] = [];
  const negScores: number[] = [];
  for (let f = 0; f < 5; f++) {
    const train = folds.flatMap((bucket, idx) => (idx === f ? [] : bucket));
    const test = folds[f];
    if (train.length === 0 || test.length === 0) continue;
    const trainPos = train.filter(s => s.y === 1).length;
    const trainNeg = train.length - trainPos;
    if (trainPos === 0 || trainNeg === 0) continue;
    const eff = (2 * trainPos * trainNeg) / train.length;
    const conf = Math.min(1, eff / FULL_CONFIDENCE_EFFECTIVE_N);
    const { weights, affinities } = fitModelFromSamples(train, conf);
    for (const s of test) {
      const closing = s.d.daysToDeadline !== null ? new Date(nowMs + s.d.daysToDeadline * DAY_MS).toISOString() : null;
      const sc = priorityScore(
        {
          closing_date: closing,
          match_score: s.d.matchScore ?? 0,
          fit_score: s.d.fitScore,
          fit_sector: s.d.fitSector ?? undefined,
          fit_work_type: s.d.fitWorkType ?? undefined,
          is_bookmarked: 0,
          has_corrigendum: 0,
          domain_tracks: s.d.domainTracks,
          portal_id: s.d.portalId ?? undefined,
          organization: s.d.organization ?? undefined,
          matched_keywords: s.d.matchedKeywords,
          estimated_value: s.d.estimatedValue
        },
        nowMs,
        weights,
        affinities
      );
      if (s.y === 1) posScores.push(sc);
      else negScores.push(sc);
    }
  }

  if (posScores.length === 0 || negScores.length === 0) return { cvAccuracy: 0.5, cvAuc: 0.5 };
  let wins = 0;
  for (const p of posScores) {
    for (const n of negScores) {
      if (p > n) wins += 1;
      else if (p === n) wins += 0.5;
    }
  }
  const cvAuc = Math.round((wins / (posScores.length * negScores.length)) * 1000) / 1000;
  const median = (arr: number[]) => {
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const threshold = (median(posScores) + median(negScores)) / 2;
  const correct = posScores.filter(p => p >= threshold).length + negScores.filter(n => n < threshold).length;
  const cvAccuracy = Math.round((correct / (posScores.length + negScores.length)) * 1000) / 1000;
  return { cvAccuracy, cvAuc };
}

/**
 * Trains an offline priority ranking model from the operator's Track/Pass/Watch/Keep history.
 * Falls back to `DEFAULT_PRIORITY_WEIGHTS` until `MIN_DECISIONS_FOR_LEARNING` and
 * `MIN_PER_CLASS_FOR_LEARNING` are met, or when disabled.
 */
export function trainPriorityModel(
  decisions: readonly TrainingDecision[],
  opts: { enabled?: boolean; resetAt?: string | null; nowMs?: number } = {}
): PriorityModelStatus {
  const enabled = opts.enabled !== false;
  const resetAt = opts.resetAt ?? null;
  const nowMs = opts.nowMs ?? Date.now();
  const samples = prepareSamples(decisions, resetAt, nowMs);
  const positiveDecisions = samples.filter(s => s.y === 1).length;
  const negativeDecisions = samples.length - positiveDecisions;
  const totalDecisions = samples.length;

  const ready =
    enabled &&
    totalDecisions >= MIN_DECISIONS_FOR_LEARNING &&
    positiveDecisions >= MIN_PER_CLASS_FOR_LEARNING &&
    negativeDecisions >= MIN_PER_CLASS_FOR_LEARNING;

  if (!ready) {
    return {
      enabled,
      active: false,
      confidence: 0,
      minSamples: MIN_DECISIONS_FOR_LEARNING,
      minPerClass: MIN_PER_CLASS_FOR_LEARNING,
      totalDecisions,
      positiveDecisions,
      negativeDecisions,
      cvAccuracy: null,
      cvAuc: null,
      trainedAt: new Date(nowMs).toISOString(),
      resetAt,
      weights: { ...DEFAULT_PRIORITY_WEIGHTS },
      affinities: {
        tracks: { ...EMPTY_PRIORITY_AFFINITIES.tracks },
        portals: { ...EMPTY_PRIORITY_AFFINITIES.portals },
        organizations: { ...EMPTY_PRIORITY_AFFINITIES.organizations },
        keywords: { ...EMPTY_PRIORITY_AFFINITIES.keywords },
        valueSlope: 0,
        fitSlope: 0,
        fitSectors: {},
        fitWorkTypes: {}
      },
      topBoosts: [],
      topPenalties: []
    };
  }

  const effectiveN = (2 * positiveDecisions * negativeDecisions) / totalDecisions;
  const confidence = Math.min(1, Math.round((effectiveN / FULL_CONFIDENCE_EFFECTIVE_N) * 1000) / 1000);
  const { weights, affinities, insights } = fitModelFromSamples(samples, confidence);
  const cv =
    totalDecisions >= 15 && positiveDecisions >= 5 && negativeDecisions >= 5
      ? crossValidate(samples, nowMs)
      : { cvAccuracy: null, cvAuc: null };

  const topBoosts = insights
    .filter(i => i.delta > 0)
    .sort((a, b) => b.delta - a.delta || b.positives - a.positives)
    .slice(0, 5);
  const topPenalties = insights
    .filter(i => i.delta < 0)
    .sort((a, b) => a.delta - b.delta || b.negatives - a.negatives)
    .slice(0, 5);

  return {
    enabled,
    active: true,
    confidence,
    minSamples: MIN_DECISIONS_FOR_LEARNING,
    minPerClass: MIN_PER_CLASS_FOR_LEARNING,
    totalDecisions,
    positiveDecisions,
    negativeDecisions,
    cvAccuracy: cv.cvAccuracy,
    cvAuc: cv.cvAuc,
    trainedAt: new Date(nowMs).toISOString(),
    resetAt,
    weights,
    affinities,
    topBoosts,
    topPenalties
  };
}
