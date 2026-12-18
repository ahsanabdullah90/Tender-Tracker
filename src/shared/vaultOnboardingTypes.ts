export const FIRM_ROLES = ['own_primary', 'own_sister', 'jv_partner'] as const;
export type FirmRole = (typeof FIRM_ROLES)[number];

export const ENTITY_TYPES = [
  'pvt_ltd',
  'public_ltd',
  'sole_prop',
  'partnership',
  'ngo_sec42',
  'university',
  'other'
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const ENTITY_TYPE_OPTIONS: Array<{ value: EntityType; label: string }> = [
  { value: 'pvt_ltd', label: 'Private Limited (Pvt. Ltd.)' },
  { value: 'public_ltd', label: 'Public Limited' },
  { value: 'sole_prop', label: 'Sole Proprietorship' },
  { value: 'partnership', label: 'Partnership / AOP' },
  { value: 'ngo_sec42', label: 'Section 42 / NGO / Trust' },
  { value: 'university', label: 'University / Institute' },
  { value: 'other', label: 'Other' }
];

export const PEC_CATEGORIES = ['C-A', 'C-B', 'C-1', 'C-2', 'C-3', 'C-4', 'C-5', 'C-6', 'Consultant'] as const;

export interface CompanyRegistration {
  id: string;
  authorityKey: string;
  authorityLabel: string;
  regNo: string;
  pecCategory?: string | null;
  pecCodes?: string | null;
  validUntil?: string | null;
}

export interface CustomRegistrationType {
  key: string;
  label: string;
}

export interface RegistrationAuthorityGroup {
  group: string;
  options: Array<{ key: string; label: string }>;
}

export const REGISTRATION_AUTHORITY_GROUPS: readonly RegistrationAuthorityGroup[] = [
  {
    group: 'Tax',
    options: [
      { key: 'ntn', label: 'NTN (FBR)' },
      { key: 'fbr_strn', label: 'FBR STRN / GST' },
      { key: 'pra', label: 'PRA' },
      { key: 'srb', label: 'SRB' },
      { key: 'kpra', label: 'KPRA' },
      { key: 'bra', label: 'BRA' },
      { key: 'fbr_atl', label: 'FBR ATL' }
    ]
  },
  {
    group: 'Incorporation & Legal',
    options: [
      { key: 'secp', label: 'SECP Incorporation' },
      { key: 'form_c', label: 'Form C / Partnership' },
      { key: 'societies_trust', label: 'Societies / Trust / Charity' }
    ]
  },
  {
    group: 'Sector & Procurement',
    options: [
      { key: 'pec', label: 'PEC' },
      { key: 'pseb', label: 'PSEB' },
      { key: 'pasha', label: 'P@SHA' },
      { key: 'epads_ppra', label: 'EPADS / PPRA' },
      { key: 'navttc_tevta', label: 'NAVTTC / TEVTA / PSDF' }
    ]
  },
  {
    group: 'Quality & Accreditation',
    options: [
      { key: 'iso', label: 'ISO Certification' },
      { key: 'pcp_ead', label: 'PCP / EAD' }
    ]
  }
];

const VAULT_PILLAR_IDS = [
  'company_profile',
  'statutory_registrations',
  'audited_financials',
  'past_projects',
  'key_personnel'
] as const;
type VaultPillarId = (typeof VAULT_PILLAR_IDS)[number];

type VaultPillarStatus = 'ready' | 'incomplete' | 'expired';

export interface VaultPillarReport {
  id: VaultPillarId;
  label: string;
  status: VaultPillarStatus;
  detail: string;
  missingItems: string[];
}

export interface VaultReadinessReport {
  scorePct: number;
  readyCount: number;
  totalPillars: 5;
  defaultFolder: string;
  pillars: VaultPillarReport[];
}

export interface VaultBulkImportResult {
  folderPath: string;
  companyId: string;
  scannedFiles: number;
  importedFiles: number;
  skippedExisting: number;
  failedFiles: Array<{ filename: string; reason: string }>;
  extractedCards: number;
  skippedDuplicates: number;
  duplicateGroupsFound: number;
  /** New files left for a later run (per-run cap reached or the run was cancelled). */
  remainingFiles: number;
  cancelled: boolean;
}

/** What a folder import would do, shown before the operator starts it (F-8). */
export interface VaultImportPreview {
  folderPath: string;
  companyId: string;
  /** Supported files found in the folder (up to 2 levels deep). */
  supportedFiles: number;
  /** Files already in the Vault (same name and size). */
  alreadyImported: number;
  /** Empty files or files over 25 MB. */
  unreadable: number;
  /** Files that are new to the Vault. */
  newFiles: number;
  /** Files the next run will take (new files up to the per-run cap). */
  willImport: number;
  /** New files left for a later run. */
  remainingAfterRun: number;
  perRunCap: number;
  /** Rough size of the files the next run reads. */
  totalMegabytes: number;
  /** One card-extraction call per file when an AI is connected, else 0. */
  estimatedAiCalls: number;
  /** Rough cost in US dollars with the small model (Claude Haiku); 0 when no AI is connected. */
  estimatedCostUsd: number;
  aiConnected: boolean;
}

export type VaultImportJobStatus = 'idle' | 'running' | 'cancelling' | 'done' | 'cancelled' | 'error';

/** Live state of the Firm Vault folder import background task. */
export interface VaultImportJobState {
  status: VaultImportJobStatus;
  folderPath: string | null;
  companyId: string | null;
  /** Files this run will go through. */
  total: number;
  /** Files finished so far (imported, skipped or failed). */
  processed: number;
  importedFiles: number;
  extractedCards: number;
  failedFiles: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  /** Set once the run ends (done or cancelled). */
  result: VaultBulkImportResult | null;
}
