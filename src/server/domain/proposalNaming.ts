import type { CompanyProfile, KnowledgeCard, ProposalPackType, RfpPrescribedForm, Tender } from '../../shared/types.js';

export const PROCUREMENT_TYPES = ['RFP', 'EOI', 'PQ', 'RFQ'] as const;
export type ProcurementType = (typeof PROCUREMENT_TYPES)[number];

export const OPPORTUNITY_SUBFOLDERS = {
  tenderDocs: '01 Tender Documents',
  internalAnalysis: '02 Internal Analysis',
  referenceDocs: '03 Reference Documents',
  submissionPackage: '04 Submission Package'
} as const;

export type OpportunityOutputSubfolder =
  typeof OPPORTUNITY_SUBFOLDERS.internalAnalysis | typeof OPPORTUNITY_SUBFOLDERS.submissionPackage;

export const EVIDENCE_SUBFOLDERS = [
  '01 Statutory & Tax',
  '02 Financials & Audit',
  '03 Past Experience',
  '04 Team CVs'
] as const;

export type EvidenceSubfolder = (typeof EVIDENCE_SUBFOLDERS)[number];

const INTERNAL_CUSTOM_RE = /\b(internal|go\/?no-?go|pre-?bid|brief|analysis|memo|notes)\b/i;

/** Sanitizes a single filename segment so it is safe on Windows and OneDrive. */
export function sanitizeFileSegment(value: string, maxLen = 70): string {
  return value
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
}

/**
 * Detects procurement type (`RFP`, `EOI`, `PQ`, `RFQ`) from tender metadata and forms,
 * honoring an explicit operator override when provided.
 */
export function detectProcurementType(
  tender: Pick<Tender, 'title' | 'description'> & { reference_no?: string | null; extracted_text?: string | null },
  forms: Pick<RfpPrescribedForm, 'form_code' | 'title'>[] = [],
  override?: ProcurementType
): ProcurementType {
  if (override && PROCUREMENT_TYPES.includes(override)) return override;

  const primary = `${tender.title || ''} ${tender.reference_no || ''}`;
  const secondary = [
    tender.description || '',
    ...forms.map(f => `${f.form_code} ${f.title}`),
    (tender.extracted_text || '').slice(0, 4000)
  ].join(' ');

  for (const text of [primary, secondary]) {
    if (/\bEOI\b|\bexpressions?\s+of\s+interest\b/i.test(text)) return 'EOI';
    if (/\bPQ\b|\bpre-?qualification\b/i.test(text)) return 'PQ';
    if (/\bRFQ\b|\brequests?\s+for\s+quotations?\b/i.test(text)) return 'RFQ';
    if (/\bRFP\b|\brequests?\s+for\s+proposals?\b/i.test(text)) return 'RFP';
  }
  return 'RFP';
}

/** Short Windows-safe bidder tag from the lead company's short_name or legal_name. */
export function resolveBidderTag(lead: Pick<CompanyProfile, 'short_name' | 'legal_name'> | null | undefined): string {
  const raw = lead?.short_name?.trim() || lead?.legal_name?.trim() || 'Bidder';
  const cleaned = sanitizeFileSegment(raw, 24);
  return cleaned || 'Bidder';
}

/** Classifies a proposal pack into `02 Internal Analysis` or `04 Submission Package`. */
export function classifyOpportunitySubfolder(packType: ProposalPackType, title?: string): OpportunityOutputSubfolder {
  if (packType === 'pack1_gonogo' || packType === 'pack2_queries') {
    return OPPORTUNITY_SUBFOLDERS.internalAnalysis;
  }
  if (packType === 'custom_document' && title && INTERNAL_CUSTOM_RE.test(title)) {
    return OPPORTUNITY_SUBFOLDERS.internalAnalysis;
  }
  return OPPORTUNITY_SUBFOLDERS.submissionPackage;
}

/**
 * Builds deterministic Windows-safe base filename `<NN> <Doc Label> - <BidderTag>`.
 * Examples:
 * - `01 Technical Proposal - DNK`
 * - `01 EOI Proposal - DNK`
 * - `01 PQ Dossier - DNK`
 * - `02 Forms & Declarations - DNK`
 * - `03 Financial Framework - DNK`
 */
export function buildProposalPackBaseName(params: {
  packType: ProposalPackType;
  procurementType: ProcurementType;
  bidderTag: string;
  customTitle?: string;
  /** Added for a profile other than the default one, so two profiles never share a file name (CI-A-1). */
  profileTag?: string;
}): string {
  const tag = sanitizeFileSegment(params.bidderTag, 24) || 'Bidder';
  let nn = '01';
  let label = 'Technical Proposal';

  switch (params.packType) {
    case 'pack1_gonogo':
      nn = '01';
      label = 'Go-No-Go & Compliance';
      break;
    case 'pack2_queries':
      nn = '02';
      label = 'Pre-Bid Queries';
      break;
    case 'pack3_technical':
      nn = '01';
      label =
        params.procurementType === 'EOI'
          ? 'EOI Proposal'
          : params.procurementType === 'PQ'
            ? 'PQ Dossier'
            : params.procurementType === 'RFQ'
              ? 'Technical Quotation'
              : 'Technical Proposal';
      break;
    case 'pack4_declarations':
      nn = '02';
      label = 'Forms & Declarations';
      break;
    case 'financial_framework':
      nn = '03';
      label = 'Financial Framework';
      break;
    case 'custom_document': {
      const isInternal =
        classifyOpportunitySubfolder('custom_document', params.customTitle) === OPPORTUNITY_SUBFOLDERS.internalAnalysis;
      nn = isInternal ? '03' : '04';
      label = sanitizeFileSegment(params.customTitle || 'Custom Document', 50) || 'Custom Document';
      break;
    }
  }

  const profile = params.profileTag ? ` [${sanitizeFileSegment(params.profileTag, 14)}]` : '';
  return `${nn} ${label} - ${tag}${profile}`;
}

export function buildProposalVersionedFilename(baseName: string, version: number, ext: '.docx' | '.xlsx'): string {
  return `${baseName} - v${version}${ext}`;
}

export function buildProposalWorkingFilename(baseName: string): string {
  return `${baseName}-WORKING.docx`;
}

/**
 * Determines which `04 Submission Package\Evidence\` subfolders are required for a bid
 * based on pack type, detected RFP forms, tender text, and verified Firm Vault cards.
 */
export function detectRequiredEvidenceSubfolders(params: {
  packType: ProposalPackType;
  forms?: Pick<RfpPrescribedForm, 'form_code' | 'title' | 'status'>[];
  tender?: Pick<Tender, 'title' | 'description'> & { extracted_text?: string | null };
  verifiedCards?: Pick<KnowledgeCard, 'card_type'>[];
}): EvidenceSubfolder[] {
  if (classifyOpportunitySubfolder(params.packType) !== OPPORTUNITY_SUBFOLDERS.submissionPackage) {
    return [];
  }

  const required = new Set<EvidenceSubfolder>();
  const activeForms = (params.forms || []).filter(f => f.status !== 'skip');
  const formText = activeForms.map(f => `${f.form_code} ${f.title}`).join(' ');
  const tenderText = `${params.tender?.title || ''} ${params.tender?.description || ''} ${(params.tender?.extracted_text || '').slice(0, 6000)}`;
  const combined = `${formText} ${tenderText}`;
  const cardTypes = new Set((params.verifiedCards || []).map(c => c.card_type));

  if (
    params.packType === 'pack4_declarations' ||
    cardTypes.has('statutory_proof') ||
    /\b(ntn|strn|secp|pec|pseb|tax|statutory|affidavit|registration|certificate|atl|fin-1)\b/i.test(combined)
  ) {
    required.add('01 Statutory & Tax');
  }

  if (
    params.packType === 'financial_framework' ||
    /\b(audit|audited|turnover|financial\s+statement|balance\s+sheet|bank|cdr|bid\s+security|boq)\b/i.test(combined)
  ) {
    required.add('02 Financials & Audit');
  }

  if (
    params.packType === 'pack3_technical' ||
    cardTypes.has('project_credential') ||
    /\b(tech-2|similar\s+experience|past\s+experience|work\s+order|completion\s+certificate|credential)\b/i.test(
      combined
    )
  ) {
    required.add('03 Past Experience');
  }

  if (
    params.packType === 'pack3_technical' ||
    cardTypes.has('personnel_cv') ||
    /\b(tech-5|tech-6|cv|curriculum\s+vitae|key\s+experts?|personnel|team\s+composition)\b/i.test(combined)
  ) {
    required.add('04 Team CVs');
  }

  return EVIDENCE_SUBFOLDERS.filter(sub => required.has(sub));
}
