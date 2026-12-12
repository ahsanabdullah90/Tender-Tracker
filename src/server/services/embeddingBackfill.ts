import {
  DEFAULT_EMBEDDING_BATCH_SIZE,
  buildTenderEmbeddingText,
  buildTrackEmbeddingText,
  embedBatchWithModelAsync,
  embedWithModelAsync,
  isModelEmbeddingAvailable,
  serializeEmbedding
} from '../domain/embeddingService.js';
import { getTendersNeedingModelEmbedding, setTenderEmbeddingIfUnchanged } from '../db/repositories/tendersRepo.js';
import { getTracksNeedingModelEmbedding, setTrackEmbeddingIfUnchanged } from '../db/repositories/tracksRepo.js';
import { safeJsonParse } from '../db/connection.js';
import {
  getKnowledgeChunksNeedingModelEmbedding,
  setKnowledgeChunkModelEmbedding
} from '../db/repositories/firmVaultRepo.js';

export interface EmbeddingBackfillReport {
  skipped: boolean;
  tendersUpdated: number;
  tracksUpdated: number;
  chunksUpdated: number;
}

let inFlight: Promise<EmbeddingBackfillReport> | null = null;
let lastRunAt: string | null = null;
let lastReport: EmbeddingBackfillReport | null = null;

/** Returns current in-process embedding backfill state. */
export function getEmbeddingBackfillRuntimeState(): {
  running: boolean;
  lastRunAt: string | null;
  lastReport: EmbeddingBackfillReport | null;
} {
  return {
    running: inFlight !== null,
    lastRunAt,
    lastReport
  };
}

/**
 * Upgrades stored embeddings to the MiniLM space: tenders, tracks and Firm Vault chunks (AI-16) whose vector is missing,
 * legacy-untagged (written before vectors were tagged) or fast-space (written while the model
 * was not loaded, or after an edit). Runs only when the model is loaded; otherwise it is a no-op,
 * and similarity keeps using the fast space for those rows, which is always safe.
 *
 * Only one backfill runs at a time; concurrent callers share the in-flight run.
 */
export function backfillModelEmbeddings(tenderLimit: number = 100): Promise<EmbeddingBackfillReport> {
  if (inFlight) return inFlight;
  inFlight = runBackfill(tenderLimit)
    .then(report => {
      lastRunAt = new Date().toISOString();
      lastReport = report;
      return report;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

const yieldToEventLoop = () => new Promise<void>(resolve => setImmediate(resolve));

async function runBackfill(tenderLimit: number): Promise<EmbeddingBackfillReport> {
  const report: EmbeddingBackfillReport = { skipped: false, tendersUpdated: 0, tracksUpdated: 0, chunksUpdated: 0 };
  if (!isModelEmbeddingAvailable()) {
    report.skipped = true;
    return report;
  }

  for (const track of getTracksNeedingModelEmbedding()) {
    const text = buildTrackEmbeddingText({
      name: track.name,
      positive_keywords: safeJsonParse<string[]>(track.positive_keywords, [])
    });
    const vec = await embedWithModelAsync(text);
    const blob = vec ? serializeEmbedding(vec, 'minilm') : null;
    if (blob && setTrackEmbeddingIfUnchanged(track, blob)) report.tracksUpdated++;
  }
  await yieldToEventLoop();

  const tenders = getTendersNeedingModelEmbedding(tenderLimit);
  for (let i = 0; i < tenders.length; i++) {
    const tender = tenders[i];
    const vec = await embedWithModelAsync(buildTenderEmbeddingText(tender));
    const blob = vec ? serializeEmbedding(vec, 'minilm') : null;
    if (blob && setTenderEmbeddingIfUnchanged(tender, blob)) report.tendersUpdated++;
    if ((i + 1) % 10 === 0) {
      await yieldToEventLoop();
    }
  }

  const chunks = getKnowledgeChunksNeedingModelEmbedding(tenderLimit);
  for (let offset = 0; offset < chunks.length; offset += DEFAULT_EMBEDDING_BATCH_SIZE) {
    const batch = chunks.slice(offset, offset + DEFAULT_EMBEDDING_BATCH_SIZE);
    const vecs = await embedBatchWithModelAsync(batch.map(c => c.content));
    for (let j = 0; j < batch.length; j++) {
      const blob = vecs[j] ? serializeEmbedding(vecs[j], 'minilm') : null;
      if (blob && setKnowledgeChunkModelEmbedding(batch[j], blob)) report.chunksUpdated++;
    }
    await yieldToEventLoop();
  }

  if (report.tendersUpdated || report.tracksUpdated || report.chunksUpdated) {
    console.log(
      `[Embedding Engine] Backfilled MiniLM vectors: ${report.tendersUpdated} tenders, ${report.tracksUpdated} tracks, ${report.chunksUpdated} Vault chunks.`
    );
  }
  return report;
}
