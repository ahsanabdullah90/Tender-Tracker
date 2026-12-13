/** The Filtered out list: scanned listings the keyword rules kept out of the Inbox (docs/13 MATCH-7). */

/** Why the keyword rules kept a scanned listing out of the Inbox. */
export const FILTERED_REASONS = [
  'no_keyword',
  'ignore_word',
  'documents_no_match',
  'documents_unread',
  'keywords_changed',
  // Operator exclusions (MATCH-12): repair and maintenance works, and tenders of PKR 25M or less.
  'repair_maintenance',
  'under_value'
] as const;
export type FilteredReason = (typeof FILTERED_REASONS)[number];

/** A scanned listing kept out of the Inbox by the keyword rules (the Filtered out list). */
export interface FilteredTender {
  id: string;
  reference_no: string | null;
  title: string;
  organization: string | null;
  portal_id: string;
  portal_name: string | null;
  direct_url: string | null;
  description: string | null;
  publish_date: string | null;
  closing_date: string | null;
  estimated_value: string | null;
  location: string | null;
  reason: FilteredReason;
  reason_detail: string | null;
  /** 1 when a wanted word was found but an ignore word stopped the match. */
  had_wanted_word: number;
  /** AI fit score 0-100 against the line of work (MATCH-10); null until checked. */
  fit_score?: number | null;
  fit_reason?: string | null;
  fit_sector?: string | null;
  fit_work_type?: string | null;
  fit_checked_at?: string | null;
  filtered_at: string;
  last_seen_at: string;
}

export interface FilteredTenderPage {
  items: FilteredTender[];
  /** Rows matching the current search and filters. */
  total: number;
  /** Whole-list figures, independent of the filters. */
  summary: {
    total: number;
    hadWantedWord: number;
    portals: { portal_id: string; portal_name: string; count: number }[];
  };
}

export type FilteredRecoveryActionKind = 'positive' | 'always_keep';

export interface FilteredRecoveryCandidate {
  phrase: string;
  kind: FilteredRecoveryActionKind;
}

export interface FilteredRecoverySuggestion {
  tenderId: string;
  tenderTitle: string;
  reason: FilteredReason;
  blockedIgnoreWord: string | null;
  suggestedTrackId: string | null;
  suggestedTrackName: string | null;
  candidates: FilteredRecoveryCandidate[];
  note: string;
}
