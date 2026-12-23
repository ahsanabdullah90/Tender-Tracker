import type { KnowledgeCard, PortalHealth, ProposalDraft, Tender } from '../../shared/types.js';

/**
 * Raw SQLite row shapes returned by `better-sqlite3` before the repositories map them to the
 * shared domain types. JSON columns are stored as TEXT; storage-only columns (embedding
 * BLOBs, extracted text, credentials) never leave `src/server/db/`.
 */

/** `SELECT COUNT(*) AS c ...` */
export interface CountRow {
  c: number;
}

/** Columns of `tenders` that hold JSON text. */
type TenderJsonColumns =
  | 'secondary_sources'
  | 'domain_tracks'
  | 'matched_keywords'
  | 'cached_dossiers'
  | 'attachment_urls'
  | 'bid_brief'
  | 'structured_summary'
  | 'gap_report'
  | 'eligibility_report';

export type TenderRow = Omit<Tender, TenderJsonColumns> & {
  [K in TenderJsonColumns]: string | null;
} & {
  rowid?: number;
  embedding?: Buffer | null;
  extracted_text?: string | null;
  summary_source_chars?: number | null;
};

/** `portal_health` row. `auth_password`/`session_cookies` are sealed (`SEC-8`). */
export type PortalHealthRow = Omit<PortalHealth, 'has_credentials' | 'is_builtin' | 'login_url' | 'auth_username'> & {
  login_url: string | null;
  auth_username: string | null;
  auth_password: string | null;
  session_cookies: string | null;
};

export interface DomainTrackRow {
  id: string;
  name: string;
  positive_keywords: string;
  negative_keywords: string;
  is_active: number;
  buyer_keywords?: string | null;
  required_keywords?: string | null;
  always_keep_keywords?: string | null;
  use_common_ignore?: number | null;
  embedding?: Buffer | null;
  profile_id?: string | null;
}

export type KnowledgeCardRow = Omit<KnowledgeCard, 'fields'> & { fields: string | null };

export type ProposalDraftRow = Omit<ProposalDraft, 'outline_json'> & { outline_json: string | null };

/** SQLite bind parameter values accepted by prepared statements. */
export type SqlValue = string | number | bigint | Buffer | null;

/** `triage_decisions` (the Inbox Track/Pass decision log); JSON columns as TEXT, was_top_pick as 0/1. */
export interface TriageDecisionRow {
  id: string;
  tender_id: string;
  decision: string;
  previous_status: string | null;
  new_status: string;
  decided_at: string;
  source: string;
  title: string | null;
  match_score: number | null;
  priority_score: number | null;
  domain_tracks: string | null;
  matched_keywords: string | null;
  portal_id: string | null;
  organization: string | null;
  days_to_deadline: number | null;
  estimated_value: string | null;
  was_top_pick: number;
  fit_score: number | null;
  fit_reason: string | null;
  fit_checked_at: string | null;
  undone_at: string | null;
  pass_reason: string | null;
}

/** Aggregated totals queried from `ai_usage_logs`. */
export interface AiUsageAggregateRow {
  calls: number;
  prompt_tokens: number;
  cache_hit_tokens: number;
  cache_miss_tokens: number;
  completion_tokens: number;
  estimated_cost_usd: number;
}

/** Per-tool breakdown row from `ai_usage_logs`. */
export interface AiUsageToolRow {
  tool_id: string;
  calls: number;
  prompt_tokens: number;
  cache_hit_tokens: number;
  completion_tokens: number;
  estimated_cost_usd: number;
}

/** Per-model breakdown row from `ai_usage_logs`. */
export interface AiUsageModelRow {
  model: string;
  calls: number;
  prompt_tokens: number;
  cache_hit_tokens: number;
  completion_tokens: number;
  estimated_cost_usd: number;
}

/** Today's spend sum row from `ai_usage_logs`. */
export interface AiSpendRow {
  spend: number;
}
