import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  EMBEDDING_DIM,
  EMBEDDING_BLOB_BYTES,
  computeFastSemanticEmbedding,
  computeTextSemanticSimilarity,
  serializeEmbedding,
  readEmbeddingBlob,
  getEmbeddingSpace,
  embedBatchWithModelAsync,
  embedTextToBlobAsync,
  __setExtractorPipelineForTests
} from '../../src/server/domain/embeddingService.js';
import { backfillModelEmbeddings } from '../../src/server/services/embeddingBackfill.js';
import { retrieveTopChunks } from '../../src/server/services/ragService.js';
import {
  db,
  initDatabase,
  createManualTender,
  updateTenderFields,
  saveDomainTrack,
  getTendersNeedingModelEmbedding,
  setTenderEmbeddingIfUnchanged,
  countTenderEmbeddingsBySpace
} from '../../src/server/db/index.js';

/** Deterministic stand-in for the MiniLM pipeline: a character-histogram vector. */
const fakeMiniLm = async (text: string) => {
  const v = new Float32Array(EMBEDDING_DIM);
  for (let i = 0; i < text.length; i++) v[(text.charCodeAt(i) * 7 + i) % EMBEDDING_DIM] += 1;
  return { data: v };
};

const unitVector = (seed: number) => {
  const v = new Float32Array(EMBEDDING_DIM);
  for (let i = 0; i < EMBEDDING_DIM; i++) v[i] = Math.sin(seed * (i + 1));
  let n = 0;
  for (const x of v) n += x * x;
  for (let i = 0; i < v.length; i++) v[i] /= Math.sqrt(n);
  return v;
};

const tenderBlob = (id: string) =>
  (db.prepare('SELECT embedding FROM tenders WHERE id = ?').get(id) as any)?.embedding as Buffer | null;

describe('Embedding vector spaces are never mixed', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM corrigendum_logs').run();
    db.prepare('DELETE FROM pipeline_audit_logs').run();
    db.prepare('DELETE FROM tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    __setExtractorPipelineForTests(null);
  });

  afterEach(() => {
    __setExtractorPipelineForTests(null);
  });

  it('tags stored vectors with their space and reads legacy BLOBs as unknown', () => {
    const v = unitVector(1);
    const fast = serializeEmbedding(v, 'fast')!;
    const model = serializeEmbedding(v, 'minilm')!;
    expect(fast.byteLength).toBe(EMBEDDING_BLOB_BYTES);
    expect(getEmbeddingSpace(fast)).toBe('fast');
    expect(getEmbeddingSpace(model)).toBe('minilm');

    const legacy = Buffer.from(v.buffer.slice(0));
    expect(legacy.byteLength).toBe(EMBEDDING_DIM * 4);
    const read = readEmbeddingBlob(legacy)!;
    expect(read.space).toBe('unknown');
    expect(read.vec[5]).toBeCloseTo(v[5], 6);

    expect(readEmbeddingBlob(Buffer.from([1, 2, 3]))).toBeNull();
  });

  it('does not compare a MiniLM vector with a fast or legacy vector', () => {
    const a = 'Supply of laptops for schools';
    const b = 'Construction of boundary wall at hospital';
    const fastOnly = computeTextSemanticSimilarity(a, b);
    const same = unitVector(7); // identical numbers on both sides would score 1.0 if compared

    expect(
      computeTextSemanticSimilarity(a, b, serializeEmbedding(same, 'minilm'), serializeEmbedding(same, 'fast'))
    ).toBeCloseTo(fastOnly, 6);
    const legacy = Buffer.from(same.buffer.slice(0));
    expect(computeTextSemanticSimilarity(a, b, legacy, legacy)).toBeCloseTo(fastOnly, 6);
    // Two MiniLM vectors are compared in the MiniLM space
    expect(
      computeTextSemanticSimilarity(a, b, serializeEmbedding(same, 'minilm'), serializeEmbedding(same, 'minilm'))
    ).toBeCloseTo(1.0, 5);
  });

  it('tags new embeddings by the engine that produced them', async () => {
    expect(getEmbeddingSpace(await embedTextToBlobAsync('Solar panels for BHUs'))).toBe('fast');
    __setExtractorPipelineForTests(fakeMiniLm);
    expect(getEmbeddingSpace(await embedTextToBlobAsync('Solar panels for BHUs'))).toBe('minilm');
  });

  it('keeps a MiniLM vector when an update does not change the embedded text', () => {
    const t = createManualTender({ title: 'Cloud servers supply', organization: 'PSEB' });
    const modelBlob = serializeEmbedding(unitVector(3), 'minilm')!;
    db.prepare('UPDATE tenders SET embedding = ? WHERE id = ?').run(modelBlob, t.id);

    updateTenderFields(t.id, {
      cached_dossiers: [{ label: 'x', localPath: '/x', mimeType: 'application/pdf', originalUrl: '', sha256: '' }],
      closing_date: '2026-12-01T09:00:00.000Z'
    });
    expect(getEmbeddingSpace(tenderBlob(t.id))).toBe('minilm');

    updateTenderFields(t.id, { description: 'Supply and installation of rack servers' });
    expect(getEmbeddingSpace(tenderBlob(t.id))).toBe('fast');
  });

  it('backfills legacy and fast vectors to MiniLM for tenders and tracks', async () => {
    const t1 = createManualTender({ title: 'Cloud servers supply', organization: 'PSEB' });
    const t2 = createManualTender({ title: 'Solar panels installation', organization: 'FDE' });
    db.prepare('UPDATE tenders SET embedding = ? WHERE id = ?').run(Buffer.from(unitVector(2).buffer.slice(0)), t1.id); // legacy
    saveDomainTrack({ name: 'IT', positive_keywords: ['servers'], negative_keywords: [] });

    expect((await backfillModelEmbeddings()).skipped).toBe(true); // no model loaded → no-op
    expect(getEmbeddingSpace(tenderBlob(t2.id))).toBe('fast');

    __setExtractorPipelineForTests(fakeMiniLm);
    const report = await backfillModelEmbeddings();
    expect(report.skipped).toBe(false);
    expect(report.tendersUpdated).toBe(2);
    expect(report.tracksUpdated).toBe(1);
    expect(getEmbeddingSpace(tenderBlob(t1.id))).toBe('minilm');
    expect(getEmbeddingSpace(tenderBlob(t2.id))).toBe('minilm');
    const trackBlob = (db.prepare('SELECT embedding FROM domain_tracks').get() as any).embedding;
    expect(getEmbeddingSpace(trackBlob)).toBe('minilm');

    expect(getTendersNeedingModelEmbedding()).toHaveLength(0);
    expect(countTenderEmbeddingsBySpace()).toEqual({ totalTenders: 2, indexedTenders: 2, modelIndexedTenders: 2 });
  });

  it('backfills Vault chunks to MiniLM and ranks MiniLM hits ahead of fast-hash ones (AI-16)', async () => {
    db.prepare('DELETE FROM knowledge_base_chunks').run();
    db.prepare(
      `INSERT OR IGNORE INTO companies (id, legal_name, short_name) VALUES ('co-ai16', 'AI16 Ltd', 'AI16')`
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO knowledge_base_items (id, company_id, title, filename, local_path)
       VALUES ('kb-ai16', 'co-ai16', 'Profile', 'p.pdf', '/p.pdf')`
    ).run();
    const addChunk = (id: string, content: string, blob: Buffer, model: string) =>
      db
        .prepare(
          `INSERT INTO knowledge_base_chunks (id, item_id, company_id, chunk_index, content, embedding, embedding_model)
           VALUES (?, 'kb-ai16', 'co-ai16', 0, ?, ?, ?)`
        )
        .run(id, content, blob, model);
    addChunk(
      'c-fast',
      'solar plant commissioning',
      serializeEmbedding(computeFastSemanticEmbedding('solar plant commissioning'), 'fast')!,
      'fast-hash-384'
    );
    addChunk('c-model', 'rack server supply', serializeEmbedding(unitVector(5), 'minilm')!, 'all-MiniLM-L6-v2');

    __setExtractorPipelineForTests(fakeMiniLm);
    const report = await backfillModelEmbeddings();
    expect(report.chunksUpdated).toBe(1);
    const fastRow = db
      .prepare("SELECT embedding, embedding_model FROM knowledge_base_chunks WHERE id = 'c-fast'")
      .get() as {
      embedding: Buffer;
      embedding_model: string;
    };
    expect(fastRow.embedding_model).toBe('all-MiniLM-L6-v2');
    expect(getEmbeddingSpace(fastRow.embedding)).toBe('minilm');
    expect((await backfillModelEmbeddings()).chunksUpdated).toBe(0);

    // A fast-hash chunk scores 1.0 against its own text, but scores from the two spaces are not
    // comparable, so the MiniLM chunk still ranks first.
    const query = 'diesel generator maintenance';
    addChunk('c-fast2', query, serializeEmbedding(computeFastSemanticEmbedding(query), 'fast')!, 'fast-hash-384');
    addChunk('c-model2', `${query} contract`, (await embedTextToBlobAsync(`${query} contract`))!, 'all-MiniLM-L6-v2');
    const hits = await retrieveTopChunks(query, { topK: 4 });
    expect(hits[0].chunkId).toBe('c-model2');
    expect(hits.findIndex(h => h.chunkId === 'c-fast2')).toBeGreaterThan(0);
  });

  it('never overwrites a concurrent edit with a vector of the old text', () => {
    const t = createManualTender({ title: 'Cloud servers supply', organization: 'PSEB' });
    const [staleRow] = getTendersNeedingModelEmbedding();
    updateTenderFields(t.id, { title: 'Cloud servers and storage supply' });

    expect(setTenderEmbeddingIfUnchanged(staleRow, serializeEmbedding(unitVector(4), 'minilm')!)).toBe(false);
    expect(getEmbeddingSpace(tenderBlob(t.id))).toBe('fast');
  });

  it('legacy blobs in the database still deserialize for the fast fallback path', () => {
    const v = computeFastSemanticEmbedding('rack servers');
    const legacy = Buffer.from(v.buffer.slice(0));
    expect(readEmbeddingBlob(legacy)!.vec.length).toBe(EMBEDDING_DIM);
  });

  it('batches Firm Vault chunk embeddings and falls back on single-string stubs (AI-16)', async () => {
    db.prepare('DELETE FROM knowledge_base_chunks').run();
    db.prepare(
      `INSERT OR IGNORE INTO companies (id, legal_name, short_name) VALUES ('co-batch', 'Batch Ltd', 'BL')`
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO knowledge_base_items (id, company_id, title, filename, local_path)
       VALUES ('kb-batch', 'co-batch', 'Profile', 'p.pdf', '/p.pdf')`
    ).run();
    for (let i = 0; i < 3; i++) {
      db.prepare(
        `INSERT INTO knowledge_base_chunks (id, item_id, company_id, chunk_index, content, embedding, embedding_model)
         VALUES (?, 'kb-batch', 'co-batch', ?, ?, ?, 'fast-hash-384')`
      ).run(
        `cb-${i}`,
        i,
        `chunk content ${i}`,
        serializeEmbedding(computeFastSemanticEmbedding(`chunk content ${i}`), 'fast')!
      );
    }

    const calls: Array<string | string[]> = [];
    __setExtractorPipelineForTests(async (input: string | string[]) => {
      calls.push(input);
      const items = Array.isArray(input) ? input : [input];
      const out = new Float32Array(items.length * EMBEDDING_DIM);
      items.forEach((txt, idx) => {
        for (let k = 0; k < EMBEDDING_DIM; k++) {
          out[idx * EMBEDDING_DIM + k] = (txt.charCodeAt(0) + k) % 13;
        }
      });
      return { data: out };
    });

    const report = await backfillModelEmbeddings();
    expect(report.chunksUpdated).toBe(3);
    expect(calls).toHaveLength(1);
    expect(Array.isArray(calls[0])).toBe(true);
    expect(calls[0]).toHaveLength(3);

    // Single-string stub fallback
    __setExtractorPipelineForTests(fakeMiniLm);
    const fallbackRes = await embedBatchWithModelAsync(['alpha tender', 'beta tender']);
    expect(fallbackRes.every(v => v instanceof Float32Array && v.length === EMBEDDING_DIM)).toBe(true);
  });
});
