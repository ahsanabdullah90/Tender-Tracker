/**
 * A tender's structured Summary (docs/13 SUM-1): the same headings for every tender, at most 500
 * words, solid facts only. An empty field is shown as "Not stated", never padded.
 */
export interface TenderSummary {
  /** What the work is: scope, quantities, objectives. */
  scope: string;
  buyer: string | null;
  location: string | null;
  /** e.g. "Closing: 25 Dec 2026, 11:00 AM", "Pre-bid meeting: 18 Dec 2026". */
  keyDates: string[];
  /** Registrations, experience, turnover, staff. */
  whoCanBid: string[];
  /** Estimated cost, bid security, tender fee. */
  money: string[];
  /** Bidding method, where and how to submit. */
  howToBid: string[];
  /** The documents the tender came with (titles, not links). */
  documents: string[];
  /** Structured quick facts (formerly separate Go / No-Go Bid Brief). */
  bidSecurity?: string | null;
  tenderFee?: string | null;
  bidMethod?: string | null;
  requiredRegistrations?: string[];
  /** 'documents' (read from its files), 'notice' (the portal's full notice text) or 'listing' (listing fields only). */
  source: 'documents' | 'notice' | 'listing';
  /** Which attached files were left out as not tender documents (a pay order, a receipt), if any. */
  sourceNote?: string | null;
  generatedAt: string;
}
