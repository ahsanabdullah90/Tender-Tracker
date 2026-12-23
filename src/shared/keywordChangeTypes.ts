/** Keyword change preview, history and undo shapes shared by the server and the Keywords page. */

/** Rule lists of a group besides its words and ignore words (MATCH-9). */
interface KeywordGroupRuleFields {
  buyer_keywords: string[];
  required_keywords: string[];
  always_keep_keywords: string[];
  use_common_ignore: number;
}

/** One keyword group as the operator edits it. Rule lists and the switch left out keep their stored values. */
export interface KeywordGroupInput extends Partial<KeywordGroupRuleFields> {
  id?: string;
  name: string;
  positive_keywords: string[];
  negative_keywords: string[];
  is_active?: number;
}

/** History id used for changes to the shared common ignore list. */
export const COMMON_IGNORE_CHANGE_ID = 'common-ignore';

/** One requested change: save (create or update) a group, delete one, or replace the common ignore list. */
export type KeywordChangeRequest =
  | { type: 'save'; track: KeywordGroupInput }
  | { type: 'delete'; id: string }
  | { type: 'common_ignore'; words: string[] };

/** A tender a keyword change moves into or out of the Inbox. */
export interface KeywordChangeTender {
  id: string;
  title: string;
  organization: string | null;
  portal_name: string | null;
  closing_date: string | null;
}

/** What a keyword change would do, worked out without saving anything. */
export interface KeywordChangePreview {
  /** Tenders that would leave the Inbox for the Filtered out list (soonest closing first). */
  leaving: { count: number; items: KeywordChangeTender[] };
  /** Tenders that would come back to the Inbox. */
  returning: { count: number; items: KeywordChangeTender[] };
  /** Tenders that match no group afterwards but stay because they were opened, bookmarked or tracked. */
  keptEngaged: number;
}

/** A group as stored in the change history (its state before or after a change). */
export interface KeywordGroupSnapshot extends Partial<KeywordGroupRuleFields> {
  id: string;
  name: string;
  positive_keywords: string[];
  negative_keywords: string[];
  is_active: number;
}

export interface KeywordChangeItem {
  action: 'create' | 'update' | 'delete';
  trackId: string;
  trackName: string;
  before: KeywordGroupSnapshot | null;
  after: KeywordGroupSnapshot | null;
  /**
   * Entered afterwards from a written record (P4-8): `before` and `after` hold only the words that were removed
   * and added, not the whole group, so the entry is shown in the history but can never be undone.
   */
  recorded?: boolean;
}

/** One entry of the keyword change history. */
export interface KeywordChangeEntry {
  id: string;
  changed_at: string;
  source: 'operator' | 'undo' | 'import';
  summary: string;
  changes: KeywordChangeItem[];
  hidden_count: number;
  returned_count: number;
  undone_at: string | null;
  /** False when already undone, or when a later change touched the same group. */
  canUndo: boolean;
}

/** Result of saving, deleting or undoing a keyword change. */
export interface KeywordChangeResult {
  success: true;
  changeId: string;
  /** Ids of the groups saved, in request order (deleted groups are left out). */
  ids: string[];
  hidden: number;
  returned: number;
}

/** Health signals for the keyword groups (MATCH-11), shown on the Keywords page. */
export interface KeywordHealth {
  /** Active groups that have not matched a new tender for 14 days (groups added in that time are left out). */
  quietGroups: string[];
  /** Words that match more than half of the unreviewed Inbox, most first. */
  dominantWords: { word: string; count: number }[];
  unreviewedInbox: number;
  /** Rows on the Filtered out list where a wanted word was stopped by an ignore word. */
  filteredHadWantedWord: number;
}
