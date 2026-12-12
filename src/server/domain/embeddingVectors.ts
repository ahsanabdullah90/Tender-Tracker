import { normalizeText } from '../../shared/documentUtils.js';
import { PROCUREMENT_CONCEPT_CLUSTERS, STOP_WORDS } from './embeddingVocabulary.js';

export const EMBEDDING_DIM = 384;
export const MAX_CACHE_ENTRIES = 2500;

// In-memory LRU cache for Fast Concept & Subword embeddings
const fastEmbeddingCache = new Map<string, Float32Array>();

/** Reads an LRU entry and marks it most recently used (a Map keeps insertion order) (AI-19). */
export function lruGet(cache: Map<string, Float32Array>, key: string): Float32Array | undefined {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

/** Stores an LRU entry, evicting the least recently used one when full. */
export function lruSet(cache: Map<string, Float32Array>, key: string, value: Float32Array): void {
  if (!cache.has(key) && cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

/** Normalizes text for embedding and token extraction. */
export const normalizeEmbeddingText = normalizeText;

function stemToken(word: string): string {
  if (word.length <= 2) {
    if (word === 'pv') return 'solar';
    if (word === 'pc') return 'computer';
    return word;
  }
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

function fnv1aHash(str: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** L2-normalizes a Float32Array in place and returns it. */
export function normalizeVectorL2(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  if (sumSq > 1e-12) {
    const invNorm = 1.0 / Math.sqrt(sumSq);
    for (let i = 0; i < vec.length; i++) {
      vec[i] *= invNorm;
    }
  }
  return vec;
}

/**
 * Vector spaces. Both produce 384-dim vectors, but their coordinates mean entirely different
 * things: a cosine between a 'fast' vector and a 'minilm' vector is meaningless noise. Every
 * stored BLOB therefore carries a 4-byte header naming its space, and similarity is only ever
 * computed between two vectors of the same space.
 */
export type EmbeddingSpace = 'fast' | 'minilm';
export type StoredEmbeddingSpace = EmbeddingSpace | 'unknown';

const BLOB_MAGIC = [0x45, 0x56]; // "EV"
const BLOB_VERSION = 1;
const BLOB_HEADER_BYTES = 4;
const SPACE_CODES: Record<EmbeddingSpace, number> = { fast: 1, minilm: 2 };
export const EMBEDDING_BLOB_BYTES = BLOB_HEADER_BYTES + EMBEDDING_DIM * 4; // 1,540
/** SQLite hex literal of the header of a MiniLM-tagged BLOB, for repository queries. */
export const MINILM_BLOB_HEADER_HEX = '45560102';

/**
 * Serializes a 384-dimensional Float32Array into a tagged 1,540-byte SQLite BLOB
 * (4-byte header naming the vector space + 1,536 bytes of float32 data).
 */
export function serializeEmbedding(
  vec: Float32Array | null | undefined,
  space: EmbeddingSpace = 'fast'
): Buffer | null {
  if (!vec || vec.length !== EMBEDDING_DIM) return null;
  const out = Buffer.alloc(EMBEDDING_BLOB_BYTES);
  out[0] = BLOB_MAGIC[0];
  out[1] = BLOB_MAGIC[1];
  out[2] = BLOB_VERSION;
  out[3] = SPACE_CODES[space];
  Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength).copy(out, BLOB_HEADER_BYTES);
  return out;
}

/**
 * Reads a stored embedding BLOB. Legacy untagged 1,536-byte BLOBs (written before tagging) are
 * returned with space 'unknown': they may be MiniLM or fast vectors and must not be compared.
 */
export function readEmbeddingBlob(
  buf: Buffer | Uint8Array | null | undefined
): { vec: Float32Array; space: StoredEmbeddingSpace } | null {
  if (!buf) return null;
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 0;
  let space: StoredEmbeddingSpace = 'unknown';

  if (
    bytes.byteLength === EMBEDDING_BLOB_BYTES &&
    bytes[0] === BLOB_MAGIC[0] &&
    bytes[1] === BLOB_MAGIC[1] &&
    bytes[2] === BLOB_VERSION
  ) {
    offset = BLOB_HEADER_BYTES;
    space = bytes[3] === SPACE_CODES.minilm ? 'minilm' : bytes[3] === SPACE_CODES.fast ? 'fast' : 'unknown';
  } else if (bytes.byteLength !== EMBEDDING_DIM * 4) {
    return null;
  }

  const copy = new Uint8Array(EMBEDDING_DIM * 4);
  copy.set(bytes.subarray(offset, offset + EMBEDDING_DIM * 4));
  return { vec: new Float32Array(copy.buffer), space };
}

/** Deserializes a stored BLOB (tagged or legacy) back into a 384-dimensional Float32Array. */
export function deserializeEmbedding(buf: Buffer | Uint8Array | null | undefined): Float32Array | null {
  return readEmbeddingBlob(buf)?.vec ?? null;
}

/** Returns the vector space a stored BLOB belongs to, or null for a missing/malformed BLOB. */
export function getEmbeddingSpace(buf: Buffer | Uint8Array | null | undefined): StoredEmbeddingSpace | null {
  return readEmbeddingBlob(buf)?.space ?? null;
}

/**
 * Computes Cosine Similarity between two 384-dimensional vectors in [-1.0, 1.0].
 * Returns 0 if either vector is null, mismatched, or zero-norm.
 */
export function cosineSimilarity(a: Float32Array | null | undefined, b: Float32Array | null | undefined): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA <= 1e-12 || normB <= 1e-12) return 0;
  return dot / Math.sqrt(normA * normB);
}

/**
 * Synchronous, deterministic 384-dimensional Semantic & Subword Embedder (< 0.1ms).
 * Projects domain concept clusters onto dims [0..63] and stemmed unigrams/bigrams/char-ngrams
 * onto dims [64..383] using signed random projection, followed by L2 unit normalization.
 */
export function computeFastSemanticEmbedding(rawText: string): Float32Array {
  const norm = normalizeEmbeddingText(rawText);
  if (!norm) return new Float32Array(EMBEDDING_DIM);

  const cached = lruGet(fastEmbeddingCache, norm);
  if (cached) return cached;

  const vec = new Float32Array(EMBEDDING_DIM);
  const padded = ` ${norm} `;

  for (const cluster of PROCUREMENT_CONCEPT_CLUSTERS) {
    let hits = 0;
    for (const term of cluster.terms) {
      if (padded.includes(` ${term} `) || (term.length >= 5 && padded.includes(` ${term}`))) {
        hits++;
      }
    }
    if (hits > 0) {
      const mag = cluster.weight * (1 + Math.log1p(hits));
      const baseDim = (cluster.id * 4) % 64;
      vec[baseDim] += mag;
      vec[baseDim + 1] += mag * 0.85;
      vec[baseDim + 2] += mag * 0.7;
      vec[baseDim + 3] += mag * 0.55;
    }
  }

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

    if (i < stemmedTokens.length - 1) {
      const bigram = `${stem}_${stemmedTokens[i + 1]}`;
      const hb = fnv1aHash(bigram, 0x85ebca6b);
      const idxB = 64 + (hb % 320);
      const signB = (hb & 1) === 0 ? 1.0 : -1.0;
      vec[idxB] += signB * 0.85;
    }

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
  lruSet(fastEmbeddingCache, norm, vec);
  return vec;
}

export function fastCacheSize(): number {
  return fastEmbeddingCache.size;
}
