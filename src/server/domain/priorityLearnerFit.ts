import {
  DEFAULT_PRIORITY_WEIGHTS,
  type LearnedPriorityInsight,
  type PriorityWeights
} from '../../shared/priorityModel.js';

// The weight and affinity fitting, split out of priorityLearner.ts (GOV-10).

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

export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
export const round2 = (v: number) => Math.round(v * 100) / 100;
export const round1 = (v: number) => Math.round(v * 10) / 10;

export interface PreparedSample {
  d: TrainingDecision;
  y: 0 | 1;
  sampleWeight: number;
  x: [number, number, number, number, number];
}

export function fitContinuousWeights(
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

export function fitGroupAffinities(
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
