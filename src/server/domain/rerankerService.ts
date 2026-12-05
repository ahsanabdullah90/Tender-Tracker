import { MODELS_DIR } from './paths.js';
import { asErrorLike } from '../../shared/errors.js';

export const RERANKER_MODEL_ID = 'Xenova/ms-marco-MiniLM-L-6-v2';

export type RerankerModelState = 'uninitialized' | 'initializing' | 'ready' | 'unavailable';

export type RerankerScorer = (queryText: string, docs: string[]) => Promise<number[]>;

let rerankerState: RerankerModelState = 'uninitialized';
let lastRerankerError: string | null = null;
let scorerFn: RerankerScorer | null = null;
let initPromise: Promise<boolean> | null = null;

function sigmoid(x: number): number {
  if (x >= 20) return 1;
  if (x <= -20) return 0;
  return 1 / (1 + Math.exp(-x));
}

function clampText(text: string, maxChars: number): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  return clean.length > maxChars ? clean.slice(0, maxChars) : clean;
}

/**
 * Initializes the local ONNX cross-encoder reranker (`Xenova/ms-marco-MiniLM-L-6-v2`, q8).
 * Skips network/disk model loading in automated Vitest runs unless `forceInitInTest` is true.
 */
export async function initRerankerModel(forceInitInTest = false): Promise<boolean> {
  if (rerankerState === 'ready' && scorerFn) return true;
  if (initPromise) return initPromise;

  if ((process.env.VITEST || process.env.NODE_ENV === 'test') && !forceInitInTest) {
    return Boolean(scorerFn);
  }

  rerankerState = 'initializing';
  initPromise = (async () => {
    try {
      const transformers = await import('@huggingface/transformers');
      transformers.env.cacheDir = MODELS_DIR;
      transformers.env.allowLocalModels = true;

      const [tokenizer, model] = await Promise.all([
        transformers.AutoTokenizer.from_pretrained(RERANKER_MODEL_ID, { cache_dir: MODELS_DIR }),
        transformers.AutoModelForSequenceClassification.from_pretrained(RERANKER_MODEL_ID, {
          cache_dir: MODELS_DIR,
          dtype: 'q8'
        })
      ]);

      const callableModel = model as unknown as (
        inputs: Record<string, unknown>
      ) => Promise<{ logits?: { data?: ArrayLike<number> } }>;

      scorerFn = async (queryText: string, docs: string[]): Promise<number[]> => {
        const cleanQuery = clampText(queryText, 300);
        if (!cleanQuery || docs.length === 0) return docs.map(() => 0);
        const scores: number[] = [];
        // Process small chunks to keep CPU and memory bounded on 16 GB laptops
        const CHUNK = 8;
        for (let i = 0; i < docs.length; i += CHUNK) {
          const slice = docs.slice(i, i + CHUNK).map(d => clampText(d, 700) || ' ');
          const queries = slice.map(() => cleanQuery);
          const encoded = tokenizer(queries, {
            text_pair: slice,
            padding: true,
            truncation: true
          }) as unknown as Record<string, unknown>;
          const output = await callableModel(encoded);
          const logits = output?.logits?.data;
          for (let j = 0; j < slice.length; j++) {
            const raw = logits && j < logits.length ? Number(logits[j]) : 0;
            const prob = Number.isFinite(raw) ? sigmoid(raw) : 0;
            scores.push(Math.round(Math.max(0, Math.min(1, prob)) * 100));
          }
        }
        return scores;
      };

      rerankerState = 'ready';
      lastRerankerError = null;
      return true;
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      lastRerankerError = err?.message || 'ONNX reranker initialization failed';
      rerankerState = 'unavailable';
      scorerFn = null;
      console.warn(`[Reranker Engine] Local cross-encoder unavailable (${lastRerankerError}).`);
      return false;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

export function isRerankerAvailable(): boolean {
  return Boolean(scorerFn);
}

/**
 * Scores `(queryText, doc)` pairs on a 0–100 relevance scale using the loaded cross-encoder.
 * Returns `null` if the reranker is not loaded or inference fails.
 */
export async function scoreCrossEncoderPairs(queryText: string, docs: string[]): Promise<number[] | null> {
  if (!scorerFn || docs.length === 0) return null;
  try {
    const scores = await scorerFn(queryText, docs);
    if (!Array.isArray(scores) || scores.length !== docs.length) return null;
    return scores.map(s => (Number.isFinite(s) ? Math.max(0, Math.min(100, Math.round(s))) : 0));
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.warn('[Reranker Engine] Cross-encoder scoring warning:', err?.message);
    return null;
  }
}

export function getRerankerStatus() {
  return {
    modelId: RERANKER_MODEL_ID,
    state: rerankerState,
    loaded: Boolean(scorerFn),
    lastError: lastRerankerError
  };
}

/** Test seam: injects a mock cross-encoder scorer (or clears it with null). */
export function __setRerankerPipelineForTests(fn: RerankerScorer | null): void {
  scorerFn = fn;
  rerankerState = fn ? 'ready' : 'uninitialized';
  lastRerankerError = null;
}
