import {
  db,
  getFilteredAttachmentUrls,
  getFilteredTender,
  getMatchTracks,
  listValueFilteredListings,
  restoreFilteredTender
} from '../db/index.js';
import { isDownloadableCandidateUrl } from '../../shared/documentUtils.js';
import { getActiveProfileRules } from '../db/repositories/profileRulesRepo.js';
import { decideValueRestore, isDepositWorded, type ValueRestoreDecision } from '../domain/valueRestoreDecision.js';
import { parseTenderValuePkr } from '../domain/tenderExclusions.js';
import { matchTracks } from '../domain/trackMatcher.js';
import { extractDocumentText } from './documentExtractor.js';
import { findEstimatedValue } from './documentFieldExtractor.js';
import { fetchFileBuffer } from './dossierManager.js';

const MAX_DOCUMENTS = 4;
const MAX_BYTES = 15 * 1024 * 1024;
/** The scope of `scope: 'under_3m'`: stored values this small were most likely bid-security figures (D-3). */
const LOW_VALUE_PKR = 3_000_000;

export interface ValueRestoreRow {
  id: string;
  title: string;
  portalId: string;
  storedValue: string | null;
  /** The value the documents state (null: none read, or none stated). */
  documentValue: string | null;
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
 * F2-14 / F2-18: rechecks Filtered out listings held for their value. Each one's documents are read without
 * saving them and `decideValueRestore` applies Ahsan's rule. Scope `deposit_worded` (default): listings whose
 * stored value is worded as a deposit or cannot be read. Scope `under_3m` (F2-18, dry run only): every listing
 * stored under PKR 3M, to see how many were deposits whatever the wording. `onlyId` rechecks exactly that listing (named by the operator), whatever its stored figure.
 * With `apply` the listings that pass go back to the Inbox for good (`byOperator`, so the sweep leaves them),
 * carrying the re-read value or none, with their documents queued. Without it nothing is written.
 */
export async function runValueRestore(options: {
  apply: boolean;
  scope?: 'deposit_worded' | 'under_3m';
  onlyId?: string;
  nowMs?: number;
  readValue?: (urls: string[]) => Promise<string | null>;
}): Promise<ValueRestoreRow[]> {
  const scope = options.scope ?? 'deposit_worded';
  if (options.apply && scope !== 'deposit_worded') throw new Error('The under_3m scope is a dry run only.');
  const nowMs = options.nowMs ?? Date.now();
  const readValue = options.readValue ?? readValueFromDocuments;
  const tracks = getMatchTracks().map(t => ({ ...t, preparedSemantic: null }));
  const candidates = listValueFilteredListings(db).filter(r => {
    if (options.onlyId) return r.id === options.onlyId; // named by the operator: scope and stored figure do not apply
    if (scope === 'under_3m') return r.valuePkr !== null && r.valuePkr < LOW_VALUE_PKR;
    return r.valuePkr === null || isDepositWorded(r.estimatedValue);
  });
  if (options.onlyId && candidates.length === 0) {
    throw new Error('Listing ' + options.onlyId + ' is not on the value-filtered list.');
  }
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
        // The under_3m check asks what the documents say, so the stored figure must not settle it.
        storedValueLabel: scope === 'under_3m' || options.onlyId ? null : candidate.estimatedValue,
        documentValueLabel,
        rules: getActiveProfileRules()
      },
      nowMs
    );
    if (options.apply && decision.action === 'restore') {
      restoreFilteredTender(listing.id, {
        byOperator: true,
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
      documentValue: documentValueLabel,
      decision
    });
  }
  return rows;
}
