/** Proposal Studio: prescribed forms, drafts, packs and submission snapshots. Re-exported by `types.ts`. */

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
