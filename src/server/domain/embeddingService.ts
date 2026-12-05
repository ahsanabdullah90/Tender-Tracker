import { MODELS_DIR } from './paths.js';
import { normalizeText } from '../../shared/documentUtils.js';
import { asErrorLike } from '../../shared/errors.js';
import { PROCUREMENT_CONCEPT_CLUSTERS, STOP_WORDS } from './embeddingVocabulary.js';
import {
  EMBEDDING_DIM,
  EMBEDDING_BLOB_BYTES,
  MINILM_BLOB_HEADER_HEX,
  BGE_BLOB_HEADER_HEX,
  getBlobHeaderHexForSpace,
  isModelEmbeddingSpace,
  normalizeVectorL2,
  serializeEmbedding,
  readEmbeddingBlob,
  deserializeEmbedding,
  getEmbeddingSpace,
  cosineSimilarity,
  type EmbeddingSpace,
  type ModelEmbeddingSpace,
  type StoredEmbeddingSpace
} from './embeddingCodec.js';

export {
  EMBEDDING_DIM,
  EMBEDDING_BLOB_BYTES,
  MINILM_BLOB_HEADER_HEX,
  BGE_BLOB_HEADER_HEX,
  getBlobHeaderHexForSpace,
  isModelEmbeddingSpace,
  normalizeVectorL2,
  serializeEmbedding,
  readEmbeddingBlob,
  deserializeEmbedding,
  getEmbeddingSpace,
  cosineSimilarity,
  type EmbeddingSpace,
  type ModelEmbeddingSpace,
  type StoredEmbeddingSpace
};

export const BGE_MODEL_ID = 'Xenova/bge-small-en-v1.5';
export const MINILM_MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
export const MODEL_ID = BGE_MODEL_ID;

export type EmbeddingModelState = 'uninitialized' | 'initializing' | 'ready' | 'fallback_keyword_only';

let modelState: EmbeddingModelState = 'uninitialized';
let activeModelId: string = BGE_MODEL_ID;
let activeModelSpace: ModelEmbeddingSpace = 'bge';
let lastModelError: string | null = null;
/** The slice of a transformers.js feature-extraction pipeline this module calls. */
export type FeatureExtractor = (
  text: string,
  opts: { pooling: 'mean'; normalize: boolean }
) => Promise<{ data: ArrayLike<number>; dims?: number[] }>;

let extractorPipeline: FeatureExtractor | null = null;
let initPromise: Promise<boolean> | null = null;

// In-memory LRU cache for ONNX embeddings (maps normalized text -> 384-dim Float32Array)
const MAX_CACHE_ENTRIES = 2500;
const onnxEmbeddingCache = new Map<string, Float32Array>();

// In-memory LRU cache for Fast Concept & Subword embeddings
const fastEmbeddingCache = new Map<string, Float32Array>();

/**
 * Normalizes text for embedding and token extraction.
 */
export const normalizeEmbeddingText = normalizeText;

export function getActiveModelSpace(): ModelEmbeddingSpace {
  return activeModelSpace;
}

export function getActiveModelBlobHeaderHex(): string {
  return getBlobHeaderHexForSpace(activeModelSpace);
}

/**
 * Lightweight morphological stemmer for English procurement terms.
 */
function stemToken(word: string): string {
  if (word.length <= 2) {
    if (word === 'pv') return 'solar';
    if (word === 'pc') return 'computer';
    return word;
  }
  // Canonical procurement root synonyms
  if (word === 'procurement' || word === 'supply' || word === 'provision' || word === 'delivery') return 'supply';
  if (word === 'notebook' || word === 'notebooks' || word.startsWith('laptop')) return 'laptop';
  if (word === 'pcs' || word === 'desktop' || word === 'desktops' || word.startsWith('comput')) return 'computer';
  if (word === 'san' || word === 'nas' || word === 'datacenter') return 'storage';
  if (word === 'rack' || word === 'blade') return 'server';
  if (word.startsWith('solar') || word.startsWith('photovolt')) return 'solar';
  if (word.startsWith('construct')) return 'construct';
  if (word.startsWith('renovat') || word.startsWith('rehabilitat') || word.startsWith('refurbish')) return 'renovat';
  if (word.startsWith('medic') || word.startsWith('hospital') || word.startsWith('clinic')) return 'medic';
  if (word.startsWith('surgic')) return 'surgic';
  if (word.startsWith('diagnost')) return 'diagnost';
  if (word.startsWith('electr')) return 'electr';
  if (word.startsWith('consult') || word.startsWith('advis')) return 'consult';
  if (word.startsWith('netw')) return 'network';
  if (word.startsWith('workstation')) return 'workstation';

  return word
    .replace(/(ization|isation|ational|fulness|ousness|iveness)$/, '')
    .replace(/(ments|ment|tions|tion|ings|ing|ance|ence|able|ible)$/, '')
    .replace(/(ies)$/, 'y')
    .replace(/(es|ed|s)$/, '');
}

/**
 * Fast FNV-1a 32-bit hash for deterministic feature projection.
 */
function fnv1aHash(str: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Synchronous, deterministic 384-dimensional Semantic & Subword Embedder (< 0.1ms).
 * Projects domain concept clusters onto dims [0..63] and stemmed unigrams/bigrams/char-ngrams
 * onto dims [64..383] using signed random projection, followed by L2 unit normalization.
 */
export function computeFastSemanticEmbedding(rawText: string): Float32Array {
  const norm = normalizeEmbeddingText(rawText);
  if (!norm) return new Float32Array(EMBEDDING_DIM);

  const cached = fastEmbeddingCache.get(norm);
  if (cached) return cached;

  const vec = new Float32Array(EMBEDDING_DIM);
  const padded = ` ${norm} `;

  // 1. Project Domain Concept Clusters onto dimensions 0..63 (multi-index spread per cluster)
  for (const cluster of PROCUREMENT_CONCEPT_CLUSTERS) {
    let hits = 0;
    for (const term of cluster.terms) {
      if (padded.includes(` ${term} `) || (term.length >= 5 && padded.includes(` ${term}`))) {
        hits++;
      }
    }
    if (hits > 0) {
      // Saturating log boost so 1 hit gives strong concept activation and multiple hits reinforce it
      const mag = cluster.weight * (1 + Math.log1p(hits));
      const baseDim = (cluster.id * 4) % 64;
      vec[baseDim] += mag;
      vec[baseDim + 1] += mag * 0.85;
      vec[baseDim + 2] += mag * 0.7;
      vec[baseDim + 3] += mag * 0.55;
    }
  }

  // 2. Project Stemmed Tokens & Word Bigrams onto dimensions 64..383
  const rawTokens = norm.split(' ').filter(t => t.length >= 2 && !STOP_WORDS.has(t));
  const stemmedTokens = rawTokens.map(stemToken);

  for (let i = 0; i < stemmedTokens.length; i++) {
    const stem = stemmedTokens[i];
    const h1 = fnv1aHash(stem, 0x811c9dc5);
    const h2 = fnv1aHash(stem, 0x9e3779b9);

    const idx1 = 64 + (h1 % 320);
    const sign1 = (h1 & 1) === 0 ? 1.0 : -1.0;
    vec[idx1] += sign1 * 1.25;

    const idx2 = 64 + (h2 % 320);
    const sign2 = (h2 & 1) === 0 ? 1.0 : -1.0;
    vec[idx2] += sign2 * 0.9;

    // Word bigram projection
    if (i < stemmedTokens.length - 1) {
      const bigram = `${stem}_${stemmedTokens[i + 1]}`;
      const hb = fnv1aHash(bigram, 0x85ebca6b);
      const idxB = 64 + (hb % 320);
      const signB = (hb & 1) === 0 ? 1.0 : -1.0;
      vec[idxB] += signB * 0.85;
    }

    // Character 4-grams for typo & transliteration resilience
    if (stem.length >= 4) {
      for (let c = 0; c <= stem.length - 4; c++) {
        const cgram = stem.slice(c, c + 4);
        const hc = fnv1aHash(cgram, 0xc2b2ae35);
        const idxC = 64 + (hc % 320);
        const signC = (hc & 1) === 0 ? 1.0 : -1.0;
        vec[idxC] += signC * 0.25;
      }
    }
  }

  normalizeVectorL2(vec);

  if (fastEmbeddingCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = fastEmbeddingCache.keys().next().value;
    if (oldestKey !== undefined) fastEmbeddingCache.delete(oldestKey);
  }
  fastEmbeddingCache.set(norm, vec);

  return vec;
}

/**
 * Initializes the local ONNX embedding pipeline (`Xenova/bge-small-en-v1.5`, falling back to
 * `Xenova/all-MiniLM-L6-v2` if unavailable) in the background.
 * Never throws; gracefully transitions to `fallback_keyword_only` if offline or in test mode.
 */
export async function initEmbeddingModel(forceInitInTest = false): Promise<boolean> {
  if (modelState === 'ready' && extractorPipeline) return true;
  if (initPromise) return initPromise;

  // In automated unit/integration tests, skip downloading models unless explicitly testing ONNX loader
  if ((process.env.VITEST || process.env.NODE_ENV === 'test') && !forceInitInTest) {
    modelState = 'ready';
    return true;
  }

  modelState = 'initializing';
  initPromise = (async () => {
    try {
      const transformers = await import('@huggingface/transformers');
      transformers.env.cacheDir = MODELS_DIR;
      transformers.env.allowLocalModels = true;

      const candidates: Array<{ id: string; space: ModelEmbeddingSpace }> = [
        { id: BGE_MODEL_ID, space: 'bge' },
        { id: MINILM_MODEL_ID, space: 'minilm' }
      ];
      let lastErr: unknown = null;
      for (const candidate of candidates) {
        try {
          extractorPipeline = await transformers.pipeline('feature-extraction', candidate.id, {
            dtype: 'q8'
          });
          activeModelId = candidate.id;
          activeModelSpace = candidate.space;
          modelState = 'ready';
          lastModelError = null;
          onnxEmbeddingCache.clear();
          return true;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error('ONNX embedding model initialization failed');
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      lastModelError = err?.message || 'ONNX model initialization failed';
      modelState = 'fallback_keyword_only';
      extractorPipeline = null;
      console.warn(
        `[Embedding Engine] Local ONNX pipeline unavailable (${lastModelError}). Using built-in concept & keyword hybrid engine.`
      );
      return false;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

/**
 * Generates a 384-dimensional neural ONNX embedding asynchronously if the ONNX pipeline is loaded,
 * or falls back seamlessly to `computeFastSemanticEmbedding`, reporting which vector space the
 * result is in so callers that persist it can tag the BLOB correctly.
 */
export async function generateEmbeddingWithSpaceAsync(
  rawText: string
): Promise<{ vec: Float32Array; space: EmbeddingSpace }> {
  const norm = normalizeEmbeddingText(rawText);
  if (!norm) return { vec: new Float32Array(EMBEDDING_DIM), space: 'fast' };
  const modelVec = await embedWithModelAsync(norm);
  if (modelVec) return { vec: modelVec, space: activeModelSpace };
  return { vec: computeFastSemanticEmbedding(norm), space: 'fast' };
}

/** Embeds text and returns a correctly tagged BLOB ready to store. */
export async function embedTextToBlobAsync(rawText: string): Promise<Buffer | null> {
  const { vec, space } = await generateEmbeddingWithSpaceAsync(rawText);
  return serializeEmbedding(vec, space);
}

/** True when the neural embedding pipeline is loaded and can produce model vectors. */
export function isModelEmbeddingAvailable(): boolean {
  return Boolean(extractorPipeline);
}

/**
 * Returns a model vector for the text, or null when the model is unavailable. Never falls back
 * to the fast space, so the result is always safe to tag with `activeModelSpace`.
 */
export async function embedWithModelAsync(rawText: string): Promise<Float32Array | null> {
  const norm = normalizeEmbeddingText(rawText);
  if (!norm) return null;

  const cachedOnnx = onnxEmbeddingCache.get(norm);
  if (cachedOnnx) return cachedOnnx;
  if (!extractorPipeline) return null;

  try {
    const output = await extractorPipeline(norm, { pooling: 'mean', normalize: true });
    if (output && output.data && output.data.length === EMBEDDING_DIM) {
      const vec = new Float32Array(output.data);
      normalizeVectorL2(vec);
      if (onnxEmbeddingCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = onnxEmbeddingCache.keys().next().value;
        if (oldest !== undefined) onnxEmbeddingCache.delete(oldest);
      }
      onnxEmbeddingCache.set(norm, vec);
      return vec;
    }
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.warn('[Embedding Engine] ONNX inference warning, using fast semantic fallback:', err?.message);
  }
  return null;
}

/**
 * Test seam: installs a fake feature-extraction pipeline (or removes it with null) so the
 * BGE/MiniLM code paths can be exercised without loading ONNX weights from disk.
 */
export function __setExtractorPipelineForTests(
  pipeline: FeatureExtractor | null,
  space: ModelEmbeddingSpace = 'bge'
): void {
  extractorPipeline = pipeline;
  activeModelSpace = space;
  activeModelId = space === 'minilm' ? MINILM_MODEL_ID : BGE_MODEL_ID;
  onnxEmbeddingCache.clear();
}

export interface PreparedSemanticVector {
  norm: string;
  fastVec: Float32Array;
  modelVec: Float32Array | null;
  modelSpace: ModelEmbeddingSpace | null;
}

/**
 * Precomputes normalized text, fast 384-dim concept vector, and optional model vector once so
 * repeated similarity comparisons across many tenders/tracks allocate zero per-pair buffers.
 */
export function prepareSemanticVector(
  rawText: string,
  precomputedBlob?: Buffer | Uint8Array | null
): PreparedSemanticVector | null {
  const norm = normalizeEmbeddingText(rawText);
  if (!norm) return null;
  const resolved = modelVectorFor(norm, precomputedBlob);
  return {
    norm,
    fastVec: computeFastSemanticEmbedding(norm),
    modelVec: resolved?.vec ?? null,
    modelSpace: resolved?.space ?? null
  };
}

/**
 * Computes cosine similarity between two precomputed semantic vectors in [0.0, 1.0].
 * Enforces `DED-6`: model vectors are only compared when both share the same `modelSpace`.
 */
export function comparePreparedSemanticVectors(
  a: PreparedSemanticVector | null,
  b: PreparedSemanticVector | null
): number {
  if (!a || !b) return 0;
  if (a.norm === b.norm) return 1.0;

  const fastSim = Math.max(0, cosineSimilarity(a.fastVec, b.fastVec));
  if (a.modelVec && b.modelVec && a.modelSpace && a.modelSpace === b.modelSpace) {
    const blobSim = Math.max(0, cosineSimilarity(a.modelVec, b.modelVec));
    return Math.max(fastSim, blobSim);
  }
  return fastSim;
}

/**
 * Computes semantic similarity between two texts in [0.0, 1.0].
 * The fast concept-space similarity is always computed from the texts themselves. A model
 * similarity is added only when BOTH sides have a vector from the exact same model space (`DED-6`).
 */
export function computeTextSemanticSimilarity(
  textA: string,
  textB: string,
  precomputedBlobA?: Buffer | Uint8Array | null,
  precomputedBlobB?: Buffer | Uint8Array | null
): number {
  return comparePreparedSemanticVectors(
    prepareSemanticVector(textA, precomputedBlobA),
    prepareSemanticVector(textB, precomputedBlobB)
  );
}

function modelVectorFor(
  norm: string,
  blob?: Buffer | Uint8Array | null
): { vec: Float32Array; space: ModelEmbeddingSpace } | null {
  const stored = readEmbeddingBlob(blob);
  if (stored && isModelEmbeddingSpace(stored.space)) {
    return { vec: stored.vec, space: stored.space };
  }
  const cached = onnxEmbeddingCache.get(norm);
  if (cached) {
    return { vec: cached, space: activeModelSpace };
  }
  return null;
}

/**
 * Builds the canonical text representation of a Domain Track for semantic embedding.
 */
export function buildTrackEmbeddingText(track: { name: string; positive_keywords: string[] }): string {
  return `${track.name} ${(track.positive_keywords || []).join(' ')}`;
}

/**
 * Builds the canonical text representation of a Tender for semantic embedding.
 */
export function buildTenderEmbeddingText(tender: {
  title: string;
  description?: string | null;
  organization?: string | null;
}): string {
  return `${tender.title || ''} ${tender.description || ''} ${tender.organization || ''}`.trim();
}

/**
 * Returns the current operational status of the embedding engine.
 */
export function getEmbeddingEngineStatus() {
  return {
    modelId: activeModelId,
    space: activeModelSpace,
    dimensions: EMBEDDING_DIM,
    state: modelState,
    onnxPipelineLoaded: Boolean(extractorPipeline),
    cachedOnnxVectors: onnxEmbeddingCache.size,
    cachedConceptVectors: fastEmbeddingCache.size,
    lastError: lastModelError
  };
}
