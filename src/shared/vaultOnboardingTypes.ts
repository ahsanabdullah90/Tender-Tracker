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
