import type { CompanyRegistration, EntityType, FirmRole } from './vaultOnboardingTypes.js';

/** Firm Vault companies, documents and cards, bid teams and the gap report. Re-exported by `types.ts`. */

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
