import {
  buildTenderEmbeddingText,
  buildTrackEmbeddingText,
  embedWithModelAsync,
  getActiveModelBlobHeaderHex,
  getActiveModelSpace,
  isModelEmbeddingAvailable,
  serializeEmbedding
} from '../domain/embeddingService.js';
import { getTendersNeedingModelEmbedding, setTenderEmbeddingIfUnchanged } from '../db/repositories/tendersRepo.js';
import { getTracksNeedingModelEmbedding, setTrackEmbeddingIfUnchanged } from '../db/repositories/tracksRepo.js';
import { safeJsonParse } from '../db/connection.js';

export interface EmbeddingBackfillReport {
  skipped: boolean;
  tendersUpdated: number;
  tracksUpdated: number;
}

let inFlight: Promise<EmbeddingBackfillReport> | null = null;

/**
 * Upgrades stored embeddings to the active neural model space (`bge` or `minilm`): tenders and
 * tracks whose vector is missing, legacy-untagged, fast-space, or from an older model space.
 * Runs only when the model is loaded; otherwise it is a no-op, and similarity keeps using the
 * fast space for those rows, which is always safe.
 *
 * Only one backfill runs at a time; concurrent callers share the in-flight run.
 */
export function backfillModelEmbeddings(tenderLimit: number = 100): Promise<EmbeddingBackfillReport> {
  if (inFlight) return inFlight;
  inFlight = runBackfill(tenderLimit).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runBackfill(tenderLimit: number): Promise<EmbeddingBackfillReport> {
  const report: EmbeddingBackfillReport = { skipped: false, tendersUpdated: 0, tracksUpdated: 0 };
  if (!isModelEmbeddingAvailable()) {
    report.skipped = true;
    return report;
  }

  const space = getActiveModelSpace();
  const headerHex = getActiveModelBlobHeaderHex();

  for (const track of getTracksNeedingModelEmbedding(headerHex)) {
    const text = buildTrackEmbeddingText({
      name: track.name,
      positive_keywords: safeJsonParse<string[]>(track.positive_keywords, [])
    });
    const vec = await embedWithModelAsync(text);
    const blob = vec ? serializeEmbedding(vec, space) : null;
    if (blob && setTrackEmbeddingIfUnchanged(track, blob)) report.tracksUpdated++;
  }

  for (const tender of getTendersNeedingModelEmbedding(tenderLimit, headerHex)) {
    const vec = await embedWithModelAsync(buildTenderEmbeddingText(tender));
    const blob = vec ? serializeEmbedding(vec, space) : null;
    if (blob && setTenderEmbeddingIfUnchanged(tender, blob)) report.tendersUpdated++;
  }

  if (report.tendersUpdated || report.tracksUpdated) {
    console.log(
      `[Embedding Engine] Backfilled ${space.toUpperCase()} vectors: ${report.tendersUpdated} tenders, ${report.tracksUpdated} tracks.`
    );
  }
  return report;
}
