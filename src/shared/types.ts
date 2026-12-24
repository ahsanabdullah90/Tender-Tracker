import type { ChecklistSummary } from './bidControlTypes.js';
import type { TenderEligibilityFields } from './eligibility.js';
import type { TenderFitFields } from './tenderFit.js';
import type { TenderDocStateFields } from './docState.js';
import type { OpportunityStatus } from './tenderStatus.js';
import type { TenderSummary } from './tenderSummary.js';
import type { GapReport } from './vaultTypes.js';
export * from './tenderStatus.js';
export * from './desktopAlerts.js';
export * from './scanTypes.js';
export * from './vaultTypes.js';
export * from './proposalTypes.js';
export type { TenderSummary } from './tenderSummary.js';
export * from './onedriveSyncTypes.js';
export * from './bidControlTypes.js';
export * from './vaultOnboardingTypes.js';
export * from './studioPreflight.js';
export type DocType =
  'notice' | 'bidding-document' | 'rfp' | 'boq' | 'tor' | 'drawings' | 'corrigendum' | 'clarification' | 'other';
export interface CachedDossier {
  label: string;
  localPath: string;
  originalUrl: string;
  mimeType: string;
  sha256: string;
  sizeBytes?: number;
  docType?: DocType;
  originalName?: string;
  addedAt?: string;
  source?: 'portal_scrape' | 'manual_upload';
  clientDocument?: boolean; // false: not the client's document, so never copied into the OneDrive `01` folder
  onOtherPc?: boolean; // after a OneDrive Pull: the file is on the other PC (documents are not in a snapshot)
}
interface SecondarySource {
  portalName: string;
  directUrl: string;
  discoveredAt: string;
}
export interface BidBrief {
  bidSecurityAmount: string | null;
  tenderFee: string | null;
  requiredRegistrations: string[];
  requiredExperience: string | null;
  deliverablesSummary: string[];
  bidMethod: string | null;
}
export interface KpiStats {
  totalTracked: number;
  closingSoon: number;
  inPipeline: number;
  unreadInbox?: number;
  unackCorrigenda: number;
  totalPortals: number;
  onlinePortals: number;
  hitlRequiredCount: number;
  usdToPkrRate?: number; // Operator FX rate used to value USD bids in Pipeline Analytics (Upgrade 4.2)
  /** The Filtered out list: all rows, those that had a wanted word (MATCH-7), added today. */
  filteredOut?: { total: number; hadWantedWord: number; today?: number };
  /** AI fit check (MATCH-10): whether it can run, and how many tenders are in the Inbox's Review list. */
  fitCheck?: { active: boolean; review: number };
  aiSpend?: { capUsd: number; spentUsd: number; capReached: boolean };
}

export interface DigestAlertItem {
  id: string;
  reference_no: string | null;
  title: string;
  organization: string;
  portal_id: string;
  portal_name: string;
  pipeline_status: OpportunityStatus;
  closing_date: string;
  closing_date_formatted: string;
  hours_remaining: number;
  direct_url: string;
  is_bookmarked: number;
}

export interface DigestSummary {
  generatedAt: string;
  withinHours: number;
  closingSoonCount: number;
  closingSoon: DigestAlertItem[];
  unacknowledgedCorrigendaCount: number;
  newMatchesLast24hCount: number;
  /** Portals that turned Blocked or Quiet in the last 24 hours. */
  portalWatch?: { portal_name: string; line: string }[];
}

export interface Tender extends TenderFitFields, TenderEligibilityFields, TenderDocStateFields {
  id: string;
  canonical_id: string;
  reference_no: string | null;
  reference_norm?: string | null;
  title: string;
  organization: string;
  portal_id: string;
  portal_name: string;
  direct_url: string;
  secondary_sources: SecondarySource[];
  domain_tracks: string[]; // e.g. ["Construction & Civil Works", "Solar & Clean Energy"]
  matched_keywords: string[];
  match_score: number; // 0 - 100
  semantic_score?: number;
  publish_date: string | null;
  closing_date: string | null; // ISO string or null for "Not Available"
  closing_date_formatted: string;
  estimated_value: string | null;
  location: string | null;
  description: string;
  cached_dossiers: CachedDossier[];
  has_corrigendum: number; // 0 or 1
  pipeline_status: OpportunityStatus;
  status_notes: string;
  result_expected_date?: string | null; // optional: when the award result is expected
  passed_at?: string | null;
  slimmed_at?: string | null;
  is_bookmarked: number;
  viewed: number;
  created_at: string;
  updated_at: string;
  // Ingestion provenance (docs/13-ingestion-pipeline-plan.md, Phase 1)
  ingestion_status?: 'staging' | 'ready' | 'awaiting_scope';
  /** 'listing' (stated by the portal) or 'upload_folder' (inferred upper bound, never used for ageing). */
  publish_date_source?: 'listing' | 'upload_folder' | null;
  deadline_source?: 'corrigendum_doc' | 'primary_doc' | 'html_detail' | 'html_row' | 'manual' | null;
  deadline_confidence?: 'high' | 'medium' | 'low' | null;
  doc_fetch_status?: 'none' | 'pending' | 'partial' | 'complete' | 'failed';
  doc_jobs_pending?: number;
  doc_jobs_processing?: number;
  doc_jobs_done?: number;
  doc_jobs_failed?: number;
  needs_review?: number;
  review_reason?: string | null;
  attachment_urls?: string[];
  bid_brief?: BidBrief | null;
  structured_summary?: TenderSummary | null; // SUM-1; not in list summaries
  gap_report?: GapReport | null;
  checklist_summary?: ChecklistSummary;
  /** Set when the operator brought the tender back from the Filtered out list, or moved it out of Review. */
  restored_at?: string | null;
}
/** Alerts (docs/10 "Alerts"): what a corrigendum changed, and the operator's decision on it. */
export type AlertChangeType = 'deadline_extension' | 'deadline_moved_earlier' | 'scope_revision' | 'attachment_update';
export type AlertStatus = 'pending' | 'accepted' | 'rejected';
export interface CorrigendumLog {
  id: string;
  tender_id: string;
  tender_title?: string;
  change_type: AlertChangeType;
  /** Alerts decision (docs/10 "Alerts"); is_acknowledged is 1 once it is no longer pending. */
  status?: AlertStatus;
  previous_value: string | null;
  new_value: string;
  is_acknowledged: number;
  detected_at: string;
}

export interface DomainTrack {
  id: string;
  name: string;
  positive_keywords: string[];
  negative_keywords: string[];
  is_active: number;
  /** Organizations looked for in the buyer's name only (MATCH-9). */
  buyer_keywords?: string[];
  /** "Only together with": the tender must also mention one of these. */
  required_keywords?: string[];
  /** Starred wanted words that beat every ignore word. */
  always_keep_keywords?: string[];
  /** 1 when the shared common ignore list applies to this group. */
  use_common_ignore?: number;
}

/** One prior tender from the same procuring agency (Upgrade 5.2). */
interface AgencyHistoryTender {
  id: string;
  title: string;
  reference_no: string | null;
  pipeline_status: OpportunityStatus;
  closing_date: string | null;
  has_corrigendum: number;
}

/** `GET /api/tenders/:id/agency-history`: this agency's past tenders and our outcomes with it (Upgrade 5.2). */
export interface AgencyHistorySummary {
  organization: string;
  normalizedName: string;
  /** Prior tenders from the same agency, excluding the current one. */
  totalTenders: number;
  corrigendumCount: number;
  /** Share of prior tenders that had a corrigendum, 0..1 (0 when there are none). */
  corrigendumRate: number;
  /** Mean days from publication (or first seen) to closing; null when no tender has both dates. */
  avgLeadTimeDays: number | null;
  outcomes: Record<OpportunityStatus, number>;
  /** Most recent prior tenders first, capped at 10. */
  recent: AgencyHistoryTender[];
}
