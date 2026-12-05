import {
  buildTenderEmbeddingText,
  computeFastSemanticEmbedding,
  cosineSimilarity,
  EMBEDDING_DIM,
  isModelEmbeddingSpace,
  normalizeVectorL2,
  readEmbeddingBlob,
  type EmbeddingSpace
} from './embeddingService.js';

export interface ShortlistTrainingSample {
  id: string;
  title: string;
  organization: string | null;
  description: string | null;
  pipeline_status: string;
  is_bookmarked: number;
  embedding: Buffer | null;
}

export interface ShortlistCandidateInput {
  id: string;
  title: string;
  organization: string | null;
  description: string | null;
  embedding: Buffer | null;
}

export interface PersonalShortlistVerdict {
  score: number;
  reason: string;
  positiveSimilarity: number;
  negativeSimilarity: number | null;
}

const POSITIVE_WEIGHTS: Record<string, number> = {
  Won: 2.0,
  Submitted: 1.5,
  'Preparing Bid': 1.5,
  'Under Review': 1.0
};

export const MIN_POSITIVE_TRAINING_SAMPLES = 2;

function samplePositiveWeight(sample: ShortlistTrainingSample): number {
  const statusWeight = POSITIVE_WEIGHTS[sample.pipeline_status] ?? 0;
  if (statusWeight > 0) return statusWeight;
  return sample.is_bookmarked === 1 ? 1.0 : 0;
}

function resolveVectorInSpace(
  input: { title: string; organization: string | null; description: string | null; embedding: Buffer | null },
  preferredSpace: EmbeddingSpace
): Float32Array {
  if (preferredSpace !== 'fast') {
    const read = readEmbeddingBlob(input.embedding);
    if (read && read.space === preferredSpace) {
      return read.vec;
    }
  }
  return computeFastSemanticEmbedding(buildTenderEmbeddingText(input));
}

function chooseSharedSpace(candidate: ShortlistCandidateInput, positives: ShortlistTrainingSample[]): EmbeddingSpace {
  const candSpace = readEmbeddingBlob(candidate.embedding)?.space;
  if (!isModelEmbeddingSpace(candSpace)) return 'fast';
  let sameSpaceCount = 0;
  for (const pos of positives) {
    if (readEmbeddingBlob(pos.embedding)?.space === candSpace) {
      sameSpaceCount++;
    }
  }
  return sameSpaceCount >= MIN_POSITIVE_TRAINING_SAMPLES ? candSpace : 'fast';
}

function buildWeightedCentroid(items: Array<{ vec: Float32Array; weight: number }>): Float32Array | null {
  if (items.length === 0) return null;
  const centroid = new Float32Array(EMBEDDING_DIM);
  for (const { vec, weight } of items) {
    for (let i = 0; i < EMBEDDING_DIM; i++) {
      centroid[i] += vec[i] * weight;
    }
  }
  return normalizeVectorL2(centroid);
}

/**
 * Computes a 0–100 personal preference score for `candidate` based on the operator's historical
 * Tracked/Won/Bookmarked vs. Passed tenders (`DED-6`: strictly compares within one vector space).
 * Returns `null` when fewer than `MIN_POSITIVE_TRAINING_SAMPLES` positive examples exist.
 */
export function scoreWithPersonalHistory(
  candidate: ShortlistCandidateInput,
  samples: ShortlistTrainingSample[]
): PersonalShortlistVerdict | null {
  const positives = samples.filter(s => s.id !== candidate.id && samplePositiveWeight(s) > 0);
  if (positives.length < MIN_POSITIVE_TRAINING_SAMPLES) return null;

  const negatives = samples.filter(
    s => s.id !== candidate.id && s.pipeline_status === 'Passed' && s.is_bookmarked !== 1
  );

  const space = chooseSharedSpace(candidate, positives);
  const candVec = resolveVectorInSpace(candidate, space);

  const usablePositives = positives
    .filter(p => space === 'fast' || readEmbeddingBlob(p.embedding)?.space === space)
    .map(p => ({
      sample: p,
      weight: samplePositiveWeight(p),
      vec: resolveVectorInSpace(p, space)
    }));
  if (usablePositives.length < MIN_POSITIVE_TRAINING_SAMPLES) return null;

  const usableNegatives = negatives
    .filter(n => space === 'fast' || readEmbeddingBlob(n.embedding)?.space === space)
    .map(n => ({
      sample: n,
      weight: 1.0,
      vec: resolveVectorInSpace(n, space)
    }));

  const posCentroid = buildWeightedCentroid(usablePositives);
  if (!posCentroid) return null;

  const centroidPosSim = Math.max(0, cosineSimilarity(candVec, posCentroid));
  // Top-3 nearest positive neighbors capture multi-sector firms better than a single mean alone
  const posSims = usablePositives
    .map(p => ({ title: p.sample.title, sim: Math.max(0, cosineSimilarity(candVec, p.vec)) }))
    .sort((a, b) => b.sim - a.sim);
  const topK = posSims.slice(0, 3);
  const topKMean = topK.reduce((sum, x) => sum + x.sim, 0) / topK.length;
  const positiveSimilarity = 0.45 * centroidPosSim + 0.55 * topKMean;

  let negativeSimilarity: number | null = null;
  if (usableNegatives.length >= 2) {
    const negCentroid = buildWeightedCentroid(usableNegatives);
    if (negCentroid) {
      negativeSimilarity = Math.max(0, cosineSimilarity(candVec, negCentroid));
    }
  }

  const net = negativeSimilarity !== null ? positiveSimilarity - 0.35 * negativeSimilarity : positiveSimilarity;
  // Map typical cosine signal [0.05 .. 0.72] onto [5 .. 98]
  const rawScore = ((net - 0.05) / 0.67) * 93 + 5;
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  const topMatch = posSims[0];
  const reasonParts = [`Matches tracked history (${Math.round(positiveSimilarity * 100)}% fit`];
  if (topMatch && topMatch.sim >= 0.35) {
    const shortTitle = topMatch.title.length > 48 ? `${topMatch.title.slice(0, 45)}…` : topMatch.title;
    reasonParts[0] += `; similar to "${shortTitle}"`;
  }
  reasonParts[0] += ')';
  if (negativeSimilarity !== null && negativeSimilarity >= 0.45) {
    reasonParts.push(`similar to passed tenders (${Math.round(negativeSimilarity * 100)}%)`);
  }

  return {
    score,
    reason: reasonParts.join(' · '),
    positiveSimilarity: Math.round(positiveSimilarity * 1000) / 1000,
    negativeSimilarity: negativeSimilarity !== null ? Math.round(negativeSimilarity * 1000) / 1000 : null
  };
}
