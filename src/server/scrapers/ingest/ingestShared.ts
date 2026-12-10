import crypto from 'crypto';
import { CachedDossier } from '../../../shared/types.js';
import { RawScrapedItem } from '../portalParsers.js';
import { normalizeText } from '../../services/deduplicator.js';
import { DocumentExtractionResult } from '../../services/documentExtractor.js';

import { MAX_DOCUMENTS_PER_TENDER } from '../../../shared/documentUtils.js';

/** Shared ingest contracts: result shapes, document caps, deterministic ids and the prior-year rule. */

export { MAX_DOCUMENTS_PER_TENDER };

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
