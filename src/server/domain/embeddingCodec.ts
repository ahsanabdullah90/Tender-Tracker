export const EMBEDDING_DIM = 384;

/**
 * Vector spaces. All produce 384-dim vectors, but their coordinates mean entirely different
 * things: a cosine between a 'fast', 'minilm', or 'bge' vector is meaningless noise (`DED-6`).
 * Every stored BLOB carries a 4-byte header naming its space, and similarity is only ever
 * computed between two vectors of the same space.
 */
export type ModelEmbeddingSpace = 'minilm' | 'bge';
export type EmbeddingSpace = 'fast' | ModelEmbeddingSpace;
export type StoredEmbeddingSpace = EmbeddingSpace | 'unknown';

const BLOB_MAGIC = [0x45, 0x56] as const; // "EV"
const BLOB_VERSION = 1;
const BLOB_HEADER_BYTES = 4;
const SPACE_CODES: Record<EmbeddingSpace, number> = { fast: 1, minilm: 2, bge: 3 };

export const EMBEDDING_BLOB_BYTES = BLOB_HEADER_BYTES + EMBEDDING_DIM * 4; // 1,540
export const MINILM_BLOB_HEADER_HEX = '45560102';
export const BGE_BLOB_HEADER_HEX = '45560103';

export function getBlobHeaderHexForSpace(space: EmbeddingSpace): string {
  const codeHex = SPACE_CODES[space].toString(16).padStart(2, '0').toUpperCase();
  return `455601${codeHex}`;
}

export function isModelEmbeddingSpace(space: StoredEmbeddingSpace | null | undefined): space is ModelEmbeddingSpace {
  return space === 'minilm' || space === 'bge';
}

/**
 * L2-normalizes a Float32Array in place and returns it.
 */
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
    space =
      bytes[3] === SPACE_CODES.bge
        ? 'bge'
        : bytes[3] === SPACE_CODES.minilm
          ? 'minilm'
          : bytes[3] === SPACE_CODES.fast
            ? 'fast'
            : 'unknown';
  } else if (bytes.byteLength !== EMBEDDING_DIM * 4) {
    return null;
  }

  const copy = new Uint8Array(EMBEDDING_DIM * 4);
  copy.set(bytes.subarray(offset, offset + EMBEDDING_DIM * 4));
  return { vec: new Float32Array(copy.buffer), space };
}

/**
 * Deserializes a stored BLOB (tagged or legacy) back into a 384-dimensional Float32Array.
 */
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
