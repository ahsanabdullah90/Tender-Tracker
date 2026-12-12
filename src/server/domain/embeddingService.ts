import { MODELS_DIR } from './paths.js';
import { asErrorLike } from '../../shared/errors.js';
import {
  EMBEDDING_DIM,
  EMBEDDING_BLOB_BYTES,
  MINILM_BLOB_HEADER_HEX,
  computeFastSemanticEmbedding,
  cosineSimilarity,
  deserializeEmbedding,
  fastCacheSize,
  getEmbeddingSpace,
  lruGet,
  lruSet,
  normalizeEmbeddingText,
  normalizeVectorL2,
  readEmbeddingBlob,
  serializeEmbedding,
  type EmbeddingSpace,
  type StoredEmbeddingSpace
} from './embeddingVectors.js';

export {
  EMBEDDING_DIM,
  EMBEDDING_BLOB_BYTES,
  MINILM_BLOB_HEADER_HEX,
  computeFastSemanticEmbedding,
  cosineSimilarity,
  deserializeEmbedding,
  getEmbeddingSpace,
  normalizeEmbeddingText,
  normalizeVectorL2,
  readEmbeddingBlob,
  serializeEmbedding,
  type EmbeddingSpace,
  type StoredEmbeddingSpace
};

export const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
export const DEFAULT_EMBEDDING_BATCH_SIZE = 16;

export type EmbeddingModelState = 'uninitialized' | 'initializing' | 'ready' | 'fallback_keyword_only';

let modelState: EmbeddingModelState = 'uninitialized';
let lastModelError: string | null = null;
/** The slice of a transformers.js feature-extraction pipeline this module calls. */
export type FeatureExtractor = (
  text: string | string[],
  opts: { pooling: 'mean'; normalize: boolean }
) => Promise<{ data: ArrayLike<number>; dims?: number[] }>;

/** Single-string extractor signature used by existing unit-test stubs. */
export type SingleFeatureExtractor = (
  text: string,
  opts: { pooling: 'mean'; normalize: boolean }
) => Promise<{ data: ArrayLike<number>; dims?: number[] }>;

let extractorPipeline: FeatureExtractor | null = null;
let initPromise: Promise<boolean> | null = null;

// In-memory LRU cache for ONNX embeddings (maps normalized text -> 384-dim Float32Array)
const onnxEmbeddingCache = new Map<string, Float32Array>();

/**
 * Initializes the local ONNX `Xenova/all-MiniLM-L6-v2` pipeline in the background.
 * Never throws; gracefully transitions to `fallback_keyword_only` if offline or in test mode.
 */
export async function initEmbeddingModel(forceInitInTest = false): Promise<boolean> {
  if (modelState === 'ready' && extractorPipeline) return true;
  if (initPromise) return initPromise;

  // In automated unit/integration tests, skip downloading 23MB unless explicitly testing ONNX loader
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

      extractorPipeline = await transformers.pipeline('feature-extraction', MODEL_ID, {
        dtype: 'q8'
      });
      modelState = 'ready';
      lastModelError = null;
      return true;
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
  if (modelVec) return { vec: modelVec, space: 'minilm' };
  return { vec: computeFastSemanticEmbedding(norm), space: 'fast' };
}

/**
 * Batched version of `generateEmbeddingWithSpaceAsync`: runs ONNX inference in slices of
 * `batchSize` (AI-16) and falls back per-item to the fast concept space when the model is absent.
 */
export async function generateEmbeddingsWithSpaceBatchAsync(
  rawTexts: string[],
  batchSize: number = DEFAULT_EMBEDDING_BATCH_SIZE
): Promise<Array<{ vec: Float32Array; space: EmbeddingSpace }>> {
  const modelVecs = await embedBatchWithModelAsync(rawTexts, batchSize);
  return rawTexts.map((raw, i) => {
    const modelVec = modelVecs[i];
    if (modelVec) return { vec: modelVec, space: 'minilm' };
    const norm = normalizeEmbeddingText(raw);
    if (!norm) return { vec: new Float32Array(EMBEDDING_DIM), space: 'fast' };
    return { vec: computeFastSemanticEmbedding(norm), space: 'fast' };
  });
}

/** Embeds text and returns a correctly tagged BLOB ready to store. */
export async function embedTextToBlobAsync(rawText: string): Promise<Buffer | null> {
  const { vec, space } = await generateEmbeddingWithSpaceAsync(rawText);
  return serializeEmbedding(vec, space);
}

/** True when the MiniLM pipeline is loaded and can produce 'minilm' vectors. */
export function isModelEmbeddingAvailable(): boolean {
  return Boolean(extractorPipeline);
}

/**
 * Returns a MiniLM vector for the text, or null when the model is unavailable. Never falls back
 * to the fast space, so the result is always safe to tag as 'minilm'.
 */
export async function embedWithModelAsync(rawText: string): Promise<Float32Array | null> {
  const norm = normalizeEmbeddingText(rawText);
  if (!norm) return null;

  const cachedOnnx = lruGet(onnxEmbeddingCache, norm);
  if (cachedOnnx) return cachedOnnx;
  if (!extractorPipeline) return null;

  try {
    const output = await extractorPipeline(norm, { pooling: 'mean', normalize: true });
    if (output && output.data && output.data.length === EMBEDDING_DIM) {
      const vec = new Float32Array(output.data);
      normalizeVectorL2(vec);
      lruSet(onnxEmbeddingCache, norm, vec);
      return vec;
    }
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.warn('[Embedding Engine] ONNX inference warning, using fast semantic fallback:', err?.message);
  }
  return null;
}

/**
 * Embeds a list of texts in batches of `batchSize` with the ONNX MiniLM pipeline (AI-16).
 * Falls back per item when a stub or runtime only supports single-string inputs.
 */
export async function embedBatchWithModelAsync(
  rawTexts: string[],
  batchSize: number = DEFAULT_EMBEDDING_BATCH_SIZE
): Promise<(Float32Array | null)[]> {
  const results: (Float32Array | null)[] = Array.from<Float32Array | null>({ length: rawTexts.length }).fill(null);
  if (rawTexts.length === 0) return results;

  const missIndices = new Map<string, number[]>();
  for (let i = 0; i < rawTexts.length; i++) {
    const norm = normalizeEmbeddingText(rawTexts[i]);
    if (!norm) continue;
    const cached = lruGet(onnxEmbeddingCache, norm);
    if (cached) {
      results[i] = cached;
      continue;
    }
    const list = missIndices.get(norm);
    if (list) list.push(i);
    else missIndices.set(norm, [i]);
  }

  if (!extractorPipeline || missIndices.size === 0) return results;

  const uniqueMisses = [...missIndices.keys()];
  const step = Math.max(1, batchSize);
  const assign = (norm: string, vec: Float32Array | null) => {
    if (!vec) return;
    for (const idx of missIndices.get(norm) ?? []) {
      results[idx] = vec;
    }
  };

  for (let offset = 0; offset < uniqueMisses.length; offset += step) {
    const slice = uniqueMisses.slice(offset, offset + step);
    if (slice.length === 1) {
      assign(slice[0], await embedWithModelAsync(slice[0]));
      continue;
    }
    let batchHandled = false;
    try {
      const output = await extractorPipeline(slice, { pooling: 'mean', normalize: true });
      if (output?.data && output.data.length === slice.length * EMBEDDING_DIM) {
        for (let j = 0; j < slice.length; j++) {
          const vec = new Float32Array(EMBEDDING_DIM);
          const base = j * EMBEDDING_DIM;
          for (let k = 0; k < EMBEDDING_DIM; k++) {
            vec[k] = output.data[base + k];
          }
          normalizeVectorL2(vec);
          lruSet(onnxEmbeddingCache, slice[j], vec);
          assign(slice[j], vec);
        }
        batchHandled = true;
      }
    } catch {
      /* fall back to single-item inference if extractor rejects arrays */
    }
    if (!batchHandled) {
      for (const norm of slice) {
        assign(norm, await embedWithModelAsync(norm));
      }
    }
  }

  return results;
}

/**
 * Test seam: installs a fake feature-extraction pipeline (or removes it with null) so the
 * MiniLM code paths can be exercised without loading the 22 MB model.
 */
export function __setExtractorPipelineForTests(pipeline: FeatureExtractor | SingleFeatureExtractor | null): void {
  extractorPipeline = pipeline as FeatureExtractor | null;
  onnxEmbeddingCache.clear();
}

export interface PreparedSemanticVector {
  norm: string;
  fastVec: Float32Array;
  minilmVec: Float32Array | null;
}

/**
 * Precomputes normalized text, fast 384-dim concept vector, and optional MiniLM vector once so
 * repeated similarity comparisons across many tenders/tracks allocate zero per-pair buffers.
 */
export function prepareSemanticVector(
  rawText: string,
  precomputedBlob?: Buffer | Uint8Array | null
): PreparedSemanticVector | null {
  const norm = normalizeEmbeddingText(rawText);
  if (!norm) return null;
  return {
    norm,
    fastVec: computeFastSemanticEmbedding(norm),
    minilmVec: minilmVectorFor(norm, precomputedBlob)
  };
}

/**
 * Computes cosine similarity between two precomputed semantic vectors in [0.0, 1.0].
 */
export function comparePreparedSemanticVectors(
  a: PreparedSemanticVector | null,
  b: PreparedSemanticVector | null
): number {
  if (!a || !b) return 0;
  if (a.norm === b.norm) return 1.0;

  const fastSim = Math.max(0, cosineSimilarity(a.fastVec, b.fastVec));
  if (a.minilmVec && b.minilmVec) {
    const blobSim = Math.max(0, cosineSimilarity(a.minilmVec, b.minilmVec));
    return Math.max(fastSim, blobSim);
  }
  return fastSim;
}

/**
 * Computes semantic similarity between two texts in [0.0, 1.0].
 * The fast concept-space similarity is always computed from the texts themselves. A MiniLM
 * similarity is added only when BOTH sides have a MiniLM vector (a 'minilm'-tagged BLOB or the
 * in-memory model cache). Fast-tagged and legacy untagged BLOBs are never compared against
 * MiniLM vectors, because the two coordinate spaces are unrelated.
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

function minilmVectorFor(norm: string, blob?: Buffer | Uint8Array | null): Float32Array | null {
  const stored = readEmbeddingBlob(blob);
  if (stored && stored.space === 'minilm') return stored.vec;
  return lruGet(onnxEmbeddingCache, norm) || null;
}

/** Builds the canonical text representation of a Domain Track for semantic embedding. */
export function buildTrackEmbeddingText(track: { name: string; positive_keywords: string[] }): string {
  return `${track.name} ${(track.positive_keywords || []).join(' ')}`;
}

/** Builds the canonical text representation of a Tender for semantic embedding. */
export function buildTenderEmbeddingText(tender: {
  title: string;
  description?: string | null;
  organization?: string | null;
}): string {
  return `${tender.title || ''} ${tender.description || ''} ${tender.organization || ''}`.trim();
}

/** Returns the current operational status of the embedding engine. */
export function getEmbeddingEngineStatus() {
  return {
    modelId: MODEL_ID,
    dimensions: EMBEDDING_DIM,
    state: modelState,
    onnxPipelineLoaded: Boolean(extractorPipeline),
    cachedOnnxVectors: onnxEmbeddingCache.size,
    cachedConceptVectors: fastCacheSize(),
    lastError: lastModelError
  };
}
