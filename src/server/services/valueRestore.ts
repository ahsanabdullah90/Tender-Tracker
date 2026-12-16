import {
  db,
  getFilteredAttachmentUrls,
  getFilteredTender,
  getMatchTracks,
  listValueFilteredListings,
  restoreFilteredTender
} from '../db/index.js';
import { isDownloadableCandidateUrl } from '../../shared/documentUtils.js';
import { decideValueRestore, type ValueRestoreDecision } from '../domain/valueRestoreDecision.js';
import { parseTenderValuePkr } from '../domain/tenderExclusions.js';
import { matchTracks } from '../domain/trackMatcher.js';
import { extractDocumentText } from './documentExtractor.js';
import { findEstimatedValue } from './documentFieldExtractor.js';
import { fetchFileBuffer } from './dossierManager.js';

/** Only listings whose stored value is under this are rechecked: a value this small is most likely a deposit. */
const LIKELY_BID_SECURITY_PKR = 3_000_000;
const MAX_DOCUMENTS = 4;
const MAX_BYTES = 15 * 1024 * 1024;

export interface ValueRestoreRow {
  id: string;
  title: string;
  portalId: string;
  storedValue: string | null;
  decision: ValueRestoreDecision;
}

/** Downloads a listing's documents (nothing is saved) and returns the largest tender value they state, if any. */
export async function readValueFromDocuments(urls: string[]): Promise<string | null> {
  let best: { label: string; pkr: number } | null = null;
  for (const url of urls.slice(0, MAX_DOCUMENTS)) {
    try {
      const buf = await fetchFileBuffer(url, undefined, 0, { maxBytes: MAX_BYTES, timeoutMs: 45_000 });
      const { text } = await extractDocumentText(buf, buf.contentType || '');
      const label = findEstimatedValue(text);
      const pkr = parseTenderValuePkr(label);
      if (label && pkr !== null && (!best || pkr > best.pkr)) best = { label, pkr };
    } catch {
      /* a document that cannot be fetched or read counts as no value */
    }
  }
  return best?.label ?? null;
}

/**
 * F2-14: rechecks the Filtered out listings held for a value under PKR 3M (likely a bid-security figure, D-3).
 * Each one's documents are read without saving them; `decideValueRestore` applies Ahsan's rule. With `apply`
 * the listings that pass go back to the Inbox carrying the re-read value (or none), and their documents are
 * queued as usual. Without it nothing is written.
 */
export async function runValueRestore(options: {
  apply: boolean;
  nowMs?: number;
  readValue?: (urls: string[]) => Promise<string | null>;
}): Promise<ValueRestoreRow[]> {
  const nowMs = options.nowMs ?? Date.now();
  const readValue = options.readValue ?? readValueFromDocuments;
  const tracks = getMatchTracks().map(t => ({ ...t, preparedSemantic: null }));
  const candidates = listValueFilteredListings(db).filter(
    r => r.valuePkr !== null && r.valuePkr < LIKELY_BID_SECURITY_PKR
  );
  const rows: ValueRestoreRow[] = [];
  for (const candidate of candidates) {
    const listing = getFilteredTender(candidate.id);
    if (!listing) continue;
    const match = matchTracks(
      {
        title: listing.title,
        organization: listing.organization || '',
        description: listing.description || '',
        referenceNo: listing.reference_no || ''
      },
      tracks,
      { preparedTenderVector: null }
    );
    const urls = getFilteredAttachmentUrls(listing.id).filter(u => isDownloadableCandidateUrl(u));
    const documentValueLabel = urls.length > 0 ? await readValue(urls) : null;
    const decision = decideValueRestore(
      {
        title: listing.title,
        closingDate: listing.closing_date,
        matchedTracks: match.matchedTracks,
        documentValueLabel
      },
      nowMs
    );
    if (options.apply && decision.action === 'restore') {
      restoreFilteredTender(listing.id, {
        byOperator: false,
        tracks: match.matchedTracks,
        keywords: match.matchedKeywords,
        matchScore: match.matchScore,
        estimatedValue: decision.valueLabel
      });
    }
    rows.push({
      id: listing.id,
      title: listing.title,
      portalId: listing.portal_id,
      storedValue: candidate.estimatedValue,
      decision
    });
  }
  return rows;
}
