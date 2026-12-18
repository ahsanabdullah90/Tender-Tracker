import type { ChecklistSummary } from './bidControlTypes.js';
import type { TenderEligibilityFields } from './eligibility.js';
import type { TenderFitFields } from './tenderFit.js';
import type { OpportunityStatus } from './tenderStatus.js';
import type { TenderSummary } from './tenderSummary.js';
export * from './tenderStatus.js';
export type { TenderSummary } from './tenderSummary.js';
export * from './onedriveSyncTypes.js';
export * from './bidControlTypes.js';
import type { CompanyRegistration, EntityType, FirmRole } from './vaultOnboardingTypes.js';
export * from './vaultOnboardingTypes.js';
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
export type ScraperErrorCode =
  | 'TIMEOUT'
  | 'TLS_ERROR'
  | 'WAF_BLOCKED'
  | 'CLOUDFLARE_HITL'
  | 'LOGIN_REQUIRED'
  | 'HTTP_4XX_5XX'
  | 'PARSE_EMPTY'
  | 'NETWORK_UNREACHABLE';

export type ScanDepth = 'quick' | 'deep';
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

export interface Tender extends TenderFitFields, TenderEligibilityFields {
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

export interface PortalHealth {
  portal_id: string;
  portal_name: string;
  category: 'Regulatory' | 'Federal/Regional' | 'Tech & Skills' | 'Multilateral' | 'Aggregator' | string;
  tier: 'playwright' | 'http';
  base_url: string;
  tenders_url: string;
  login_url?: string;
  auth_username?: string;
  has_credentials?: boolean;
  session_cookies?: string;
  status: 'online' | 'scanning' | 'hitl_required' | 'selector_broken' | 'error';
  last_scan_at: string | null;
  last_items_found: number;
  consecutive_zero_yields: number;
  last_error_message: string | null;
  last_error_code?: ScraperErrorCode | null;
  access_mode?: 'public' | 'login_required' | 'cloudflare' | 'offline_broken' | string;
  verified_status?: string;
  last_success_at?: string | null;
  pages_scanned?: number;
  /** Listing pages holding open tenders, when the portal shows it; more than pages_scanned = incomplete scan. */
  pages_available?: number | null;
  /** Operator override: warn Quiet after this many days without a new listing (null = learned). */
  quiet_after_days?: number | null;
  is_builtin?: boolean;
}

export interface DocumentQueueStatus {
  isFetching: boolean;
  readyPending: number;
  readyTenders?: number;
  awaitingScopePending: number;
  awaitingScopeTenders?: number;
  totalPending: number;
  processing?: number;
  processingTenders?: number;
  activeTenderIds?: string[];
  completedInRun: number;
  lastUpdatedAt?: string | null;
}

export interface ScanStatus {
  isScanning: boolean;
  currentPortal: string | null;
  activePortals?: string[];
  scanDepth?: ScanDepth;
  progressPercent: number;
  completedPortals: number;
  totalPortals: number;
  newTendersFound: number;
  corrigendaFound: number;
  lastScanTimestamp: string | null;
  lastFullScanTimestamp?: string | null;
  /** Documents moved to the background queue because the scan's time budget was spent. */
  documentsDeferred?: number;
  /** Scanned documents waiting for Gemini Vision because the scan's Vision budget was spent. */
  visionDeferred?: number;
  /** Tenders held without immediate track match, pending document download/analysis (docs/15 F2). */
  heldForScope?: number;
  /** Explains why a requested scan was paused/deferred (e.g. offline or slow network). */
  pausedReason?: string | null;
  /** Live status of the background document download queue. */
  docQueue?: DocumentQueueStatus;
  /** Scan-completion alert summary for Windows tray toasts (Upgrade 4.3). */
  alerts?: DesktopAlertSummary;
}

/** Tray toast summary attached to `GET /api/scan/status` and `scan_progress` SSE events (Upgrade 4.3). */
export interface DesktopAlertSummary {
  enabled: boolean;
  minMatchScore: number;
  highMatchNewCount: number;
  urgent24hCount: number;
  unacknowledgedCorrigendaCount: number;
  highMatch: { id: string; title: string; matchScore: number }[];
  urgent24h: { id: string; title: string; closingDate: string }[];
  /** Portals that turned Blocked or Quiet in the last 6 hours (one toast each). */
  portalWatch?: { id: string; portalName: string; line: string }[];
}

export interface SessionLogMeta {
  filename: string;
  createdAt: string;
  sizeBytes: number;
  isCurrent: boolean;
  lineCount?: number;
  errorCount?: number;
  warnCount?: number;
}

export type NetworkState = 'online' | 'degraded' | 'offline';

export interface NetworkStatus {
  state: NetworkState;
  latencyMs: number | null;
  checkedAt: string | null;
  reason: string | null;
  heavyTasksPaused: boolean;
  deferredHeavyTasks: {
    deepScanPending: boolean;
    pendingDocumentJobs: number;
  };
}

// ---------------------------------------------------------------------------
// Phase 4 (WS5a): Multi-Company Firm Vault, Hybrid RAG & Compliance Gap Engine
// ---------------------------------------------------------------------------
export type VaultDocumentKind =
  | 'past_proposal'
  | 'company_profile'
  | 'cv'
  | 'work_order_or_certificate'
  | 'statutory_certificate'
  | 'letterhead'
  | 'other';

export const VAULT_DOCUMENT_KINDS: readonly VaultDocumentKind[] = [
  'past_proposal',
  'company_profile',
  'cv',
  'work_order_or_certificate',
  'statutory_certificate',
  'letterhead',
  'other'
];

export type KnowledgeCardType =
  'project_credential' | 'personnel_cv' | 'statutory_proof' | 'methodology_block' | 'boilerplate_block';

export const KNOWLEDGE_CARD_TYPES: readonly KnowledgeCardType[] = [
  'project_credential',
  'personnel_cv',
  'statutory_proof',
  'methodology_block',
  'boilerplate_block'
];

export interface CompanyProfile {
  id: string;
  legal_name: string;
  short_name: string;
  firm_role?: FirmRole;
  entity_type?: EntityType | null;
  registrations?: CompanyRegistration[];
  ntn?: string | null;
  sales_tax_regs?: string | null;
  secp_no?: string | null;
  pec_pseb_regs?: string | null;
  annual_turnover_pkr?: string | null;
  authorized_signatory_name?: string | null;
  authorized_signatory_designation?: string | null;
  registered_address?: string | null;
  letterhead_path?: string | null;
  logo_path?: string | null;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeBaseItem {
  id: string;
  company_id: string;
  title: string;
  doc_kind: VaultDocumentKind;
  filename: string;
  local_path: string;
  mime_type: string;
  size_bytes: number;
  extracted_text?: string;
  chunk_count: number;
  created_at: string;
}

export interface KnowledgeCard {
  id: string;
  company_id: string;
  card_type: KnowledgeCardType;
  title: string;
  source_item_id?: string | null;
  verified: number;
  valid_until?: string | null;
  fields: Record<string, unknown>;
  created_at: string;
  updated_at: string;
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

/** A merge candidate returned by `GET /api/vault/cards/duplicates` (Upgrade 4.4). */
export interface DuplicateCardPair {
  primary: KnowledgeCard;
  duplicate: KnowledgeCard;
  reason: 'same_title' | 'similar_title' | 'same_person';
  similarity: number;
}

export interface BidTeamMember {
  company_id: string;
  role: 'lead' | 'jv_partner';
  legal_name?: string;
  short_name?: string;
}

export interface ComplianceGapItem {
  area: string;
  requirement: string;
  description: string;
  risk_level: 'high' | 'medium' | 'low';
  recommendation: string;
  matched_evidence?: string[];
}

export interface GapReport {
  generated_at: string;
  model: string;
  summary: string;
  overall_readiness: 'ready' | 'gaps_found' | 'critical_gaps';
  gaps: ComplianceGapItem[];
}

// ---------------------------------------------------------------------------
// Phase 5 (WS5b-5d): Proposal Studio, Prescribed Forms & Word/Excel Packs
// ---------------------------------------------------------------------------

export type RfpFormFidelity = 'exact' | 'rebuilt' | 'manual';
export type RfpFormStatus = 'include' | 'skip' | 'manual';

export interface RfpPrescribedForm {
  id: string;
  tender_id: string;
  form_code: string;
  title: string;
  source_doc: string;
  page_range: string;
  target_pack: ProposalPackType;
  fidelity: RfpFormFidelity;
  status: RfpFormStatus;
  raw_excerpt?: string | null;
  created_at: string;
  updated_at: string;
}

export type ProposalPackType =
  | 'pack1_gonogo'
  | 'pack2_queries'
  | 'pack3_technical'
  | 'pack4_declarations'
  | 'financial_framework'
  | 'custom_document';

export const PROPOSAL_PACK_TYPES: readonly ProposalPackType[] = [
  'pack1_gonogo',
  'pack2_queries',
  'pack3_technical',
  'pack4_declarations',
  'financial_framework',
  'custom_document'
];

export interface ProposalOutlineSection {
  heading: string;
  notes: string;
}

export interface ProposalDraft {
  id: string;
  tender_id: string;
  pack_type: ProposalPackType;
  title: string;
  version: number;
  status: 'draft' | 'approved' | 'submitted';
  content_markdown: string;
  outline_json?: ProposalOutlineSection[] | null;
  outline_approved: number;
  docx_path?: string | null;
  working_docx_path?: string | null;
  xlsx_path?: string | null;
  sha256?: string | null;
  is_stale: number;
  stale_reason?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProposalSnapshot {
  id: string;
  tender_id: string;
  submitted_at: string;
  files: Array<{
    pack_type: ProposalPackType;
    title: string;
    filename: string;
    path: string;
    sha256: string;
  }>;
}
