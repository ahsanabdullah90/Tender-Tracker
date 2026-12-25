import crypto from 'crypto';
import { CachedDossier } from '../../../shared/types.js';
import { RawScrapedItem } from '../portalParsers.js';
import { normalizeText } from '../../services/deduplicator.js';
import { DocumentExtractionResult } from '../../services/documentExtractor.js';
import { purgeTenderFiles } from '../../services/dossierStore.js';
import { inferPublishDateFromUrl } from '../../domain/dateParser.js';
import { deleteStagedTender, recordTenderSuppression } from '../../db/index.js';
import {
  enqueueDocumentJobs,
  refreshTenderDocFetchStatus,
  type EnqueueJobInput
} from '../../db/repositories/ingestJobsRepo.js';
import { recordDateReading } from '../../db/repositories/dateReadingsRepo.js';
import { asErrorLike, reportIgnoredError } from '../../../shared/errors.js';

/** Shared ingest contracts and helpers: result shapes, deterministic ids, the prior-year rule, and the
 * reject / queue / publish-date steps every ingest path repeats (SCR-9, SCR-10). */

export interface ProcessTenderResult {
  isNew: boolean;
  hasCorrigendum: boolean;
  matched: boolean;
  /** Held (hidden) until its documents are read, because the listing matched no track (docs/15 F2). */
  awaitingScope?: boolean;
}

export interface UpfrontExtraction {
  dossier: CachedDossier;
  result: DocumentExtractionResult;
}

export const NOT_MATCHED: ProcessTenderResult = { isNew: false, hasCorrigendum: false, matched: false };

/**
 * Rule B6c helper: true when the text mentions at least one year from 2010 up to last calendar
 * year and no current or future year. The window moves with the clock (it used to be hard-coded
 * to 2010-2025, so prior-year 2026 notices would have slipped through from January 2027).
 */
export function referencesOnlyPriorYears(text: string, now: Date = new Date()): boolean {
  const currentYear = now.getFullYear();
  const years = Array.from(text.matchAll(/(?<!\d)(20\d{2})(?!\d)/g), m => parseInt(m[1], 10));
  // Fiscal-year spans such as "FY 2025-26" run July-June, so they count as current until 30 June
  // of their end year (2026), and as a prior year from July onwards.
  for (const m of text.matchAll(/(?<!\d)20\d{2}\s*[-/–]\s*(\d{2})(?!\d)/g)) {
    const fyEndYear = 2000 + parseInt(m[1], 10);
    const fyStillOpen = fyEndYear > currentYear || (fyEndYear === currentYear && now.getMonth() < 6);
    years.push(fyStillOpen ? currentYear : currentYear - 1);
  }
  const inRange = years.filter(y => y >= 2010 && y <= currentYear + 5);
  if (inRange.length === 0) return false;
  return inRange.some(y => y < currentYear) && !inRange.some(y => y >= currentYear);
}

/** Deterministic tender id: portal + listing reference + normalised title + link. */
export function computeTenderId(
  portalId: string,
  item: Pick<RawScrapedItem, 'referenceNo' | 'title' | 'directUrl'>
): string {
  const idMaterial = `${portalId}:${item.referenceNo || ''}:${normalizeText(item.title)}:${item.directUrl}`;
  const tenderHash = crypto.createHash('sha256').update(idMaterial).digest('hex').slice(0, 16);
  return `tender-${portalId}-${tenderHash}`;
}

/** The month a CMS upload folder (`/2026/05/`) in the listing or document links points to, or null. */
export function inferUploadFolderDate(item: Pick<RawScrapedItem, 'directUrl'>, candidates: string[]): string | null {
  return inferPublishDateFromUrl(item.directUrl) || candidates.map(inferPublishDateFromUrl).find(Boolean) || null;
}

/**
 * The publish date to store: the listing's own date, else an upload-folder month marked as such
 * (an upper bound, never used for ageing; docs/16 A2), else null.
 */
export function resolvePublishDate(
  item: Pick<RawScrapedItem, 'directUrl' | 'publishDate'>,
  candidates: string[]
): { publishDate: string | null; publishDateSource: 'listing' | 'upload_folder' | null; inferred: string | null } {
  if (item.publishDate) return { publishDate: item.publishDate, publishDateSource: 'listing', inferred: null };
  const inferred = inferUploadFolderDate(item, candidates);
  return { publishDate: inferred, publishDateSource: inferred ? 'upload_folder' : null, inferred };
}

/** Keeps what the listing and each document said a new tender's closing date is (UP-6). */
export function recordNewTenderDates(
  tenderId: string,
  portalName: string,
  listedDate: string | null,
  extractions: UpfrontExtraction[]
): void {
  recordDateReading(tenderId, 'html_row', portalName, listedDate);
  for (const { dossier, result } of extractions) {
    const source = result.docType === 'corrigendum' ? 'corrigendum_doc' : 'primary_doc';
    const origin = dossier.label || dossier.originalName;
    recordDateReading(tenderId, source, origin, result.closingDateISO, { key: dossier.sha256 });
  }
}

/**
 * Turns a new listing away after its checks (past deadline, stale or prior-year notice): drops the
 * staged row and any downloaded files, and suppresses it so the next scan does not fetch it again.
 */
export function rejectNewTender(
  tenderId: string,
  canonicalId: string,
  closingDate: string | null,
  reason: 'auto-expired' | 'stale',
  opts: { staged: boolean; hadDossiers: boolean }
): ProcessTenderResult {
  if (opts.staged) deleteStagedTender(tenderId);
  if (opts.hadDossiers) purgeTenderFiles([tenderId]);
  try {
    recordTenderSuppression(tenderId, canonicalId, closingDate, reason);
  } catch (err) {
    reportIgnoredError('Ingest', err);
  }
  return { isNew: false, hasCorrigendum: false, matched: true };
}

/**
 * Queues document jobs for the background worker and refreshes the tender's document status (when
 * jobs were added, or always with `refresh: 'always'`). Never throws: a queue error is logged, so a
 * scan carries on. Returns how many jobs were added.
 */
export function queueTenderDocuments(
  tenderId: string,
  jobs: EnqueueJobInput[],
  opts: { context: string; refresh?: 'always' | 'if-added' }
): number {
  if (jobs.length === 0) return 0;
  try {
    const added = enqueueDocumentJobs(tenderId, jobs);
    if (added > 0 || opts.refresh === 'always') refreshTenderDocFetchStatus(tenderId);
    return added;
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.warn(`[CrawlIngest] Could not queue ${opts.context} for ${tenderId}:`, err.message);
    return 0;
  }
}
