export const VAULT_PILLAR_IDS = [
  'company_profile',
  'statutory_registrations',
  'audited_financials',
  'past_projects',
  'key_personnel'
] as const;
export type VaultPillarId = (typeof VAULT_PILLAR_IDS)[number];

export type VaultPillarStatus = 'ready' | 'incomplete' | 'expired';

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
}
