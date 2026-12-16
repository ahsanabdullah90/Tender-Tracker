import fs from 'fs';
import path from 'path';
import type { VaultBulkImportResult, VaultImportPreview } from '../../shared/vaultOnboardingTypes.js';
import { asErrorLike } from '../../shared/errors.js';
import { findDuplicateKnowledgeCardGroups, getCompanyById, listCompanies, listKnowledgeItems } from '../db/index.js';
import { inferVaultDocKindFromFilename } from '../domain/vaultReadiness.js';
import { oneDriveRoot } from './bidFolderSettings.js';
import { hasTextAiEngine } from './ocrService.js';
import { ingestKnowledgeDocument } from './ragService.js';
import { extractCardsFromVaultDocument } from './vaultCardExtractor.js';

const SUPPORTED_EXTS = new Set(['.pdf', '.docx', '.txt', '.md', '.png', '.jpg', '.jpeg', '.webp']);
const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
/** New files one run takes; the rest wait for the next run (F-8). */
export const VAULT_IMPORT_FILE_CAP = 50;
/** Rough dollars per file for card extraction with the small model (up to ~12k tokens in, ~1k out). */
const ESTIMATED_COST_PER_FILE_USD = 0.015;

export class VaultImportError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
    this.name = 'VaultImportError';
  }
}

/** `<OneDrive>\DNK Work\Firm Vault`, or an empty string when OneDrive is not installed on this PC. */
export function defaultVaultFolder(): string {
  const root = oneDriveRoot();
  return root ? path.join(root, 'DNK Work', 'Firm Vault') : '';
}

function collectSupportedFiles(rootDir: string, maxDepth = 2): string[] {
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SUPPORTED_EXTS.has(ext)) files.push(full);
      }
    }
  };
  walk(rootDir, 0);
  return files;
}

/** Checks the folder and company for an import or preview, with messages an operator can act on (D6-3). */
function resolveImportTarget(params: { folderPath?: string; companyId?: string }) {
  const typed = params.folderPath?.trim() ?? '';
  const folderPath = typed || defaultVaultFolder();
  if (!folderPath) {
    throw new VaultImportError(
      'OneDrive was not found on this PC, so there is no default Firm Vault folder. Type the full path of the folder that holds your documents, for example C:\\Firm Vault.',
      400
    );
  }
  if (!path.isAbsolute(folderPath)) {
    throw new VaultImportError(
      `"${folderPath}" is not a full folder path. Type the whole path, for example C:\\Firm Vault.`,
      400
    );
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(folderPath);
  } catch {
    throw new VaultImportError(`Folder not found: ${folderPath}`, 400);
  }
  if (!stat.isDirectory()) {
    throw new VaultImportError(`Not a directory: ${folderPath}`, 400);
  }
  const company = params.companyId ? getCompanyById(params.companyId) : (listCompanies()[0] ?? null);
  if (!company) {
    throw new VaultImportError('Add a company in Firm Vault before importing documents.', 400);
  }
  const existingKeys = new Set(listKnowledgeItems(company.id).map(i => `${i.filename.toLowerCase()}|${i.size_bytes}`));
  return { folderPath, company, existingKeys, filePaths: collectSupportedFiles(folderPath) };
}

/** Counts what an import would do, without reading file contents or calling any AI (F-8). */
export function previewVaultFolder(params: { folderPath?: string; companyId?: string }): VaultImportPreview {
  const { folderPath, company, existingKeys, filePaths } = resolveImportTarget(params);
  let alreadyImported = 0;
  let unreadable = 0;
  const fresh: number[] = [];
  for (const fullPath of filePaths) {
    try {
      const size = fs.statSync(fullPath).size;
      if (size === 0 || size > MAX_IMPORT_BYTES) unreadable++;
      else if (existingKeys.has(`${path.basename(fullPath).toLowerCase()}|${size}`)) alreadyImported++;
      else fresh.push(size);
    } catch {
      unreadable++;
    }
  }
  const taken = fresh.slice(0, VAULT_IMPORT_FILE_CAP);
  const aiConnected = hasTextAiEngine('vault_extract');
  return {
    folderPath,
    companyId: company.id,
    supportedFiles: filePaths.length,
    alreadyImported,
    unreadable,
    newFiles: fresh.length,
    willImport: taken.length,
    remainingAfterRun: fresh.length - taken.length,
    perRunCap: VAULT_IMPORT_FILE_CAP,
    totalMegabytes: Math.round((taken.reduce((a, b) => a + b, 0) / (1024 * 1024)) * 10) / 10,
    estimatedAiCalls: aiConnected ? taken.length : 0,
    estimatedCostUsd: aiConnected ? Math.round(taken.length * ESTIMATED_COST_PER_FILE_USD * 100) / 100 : 0,
    aiConnected
  };
}

export interface VaultImportControl {
  /** Checked between files; true stops the run after the current file. */
  shouldCancel?: () => boolean;
  /** Called once the number of files this run will go through is known. */
  onStart?: (total: number) => void;
  /** Called after each file with the running totals. */
  onProgress?: (p: { processed: number; importedFiles: number; extractedCards: number; failedFiles: number }) => void;
}

/**
 * Ingests up to `VAULT_IMPORT_FILE_CAP` new Firm Vault files from a local or OneDrive folder for a company,
 * extracts unverified Knowledge Cards into the Review & Confirm queue, and reports duplicate card groups.
 * Existing files are skipped for free; `control` lets the background task report progress and stop early.
 */
export async function importVaultFolder(
  params: { folderPath?: string; companyId?: string },
  control: VaultImportControl = {}
): Promise<VaultBulkImportResult> {
  const { folderPath, company, existingKeys, filePaths } = resolveImportTarget(params);
  let importedFiles = 0;
  let skippedExisting = 0;
  let extractedCards = 0;
  let skippedDuplicates = 0;
  let processed = 0;
  let cancelled = false;
  let remainingFiles = 0;
  const failedFiles: Array<{ filename: string; reason: string }> = [];
  control.onStart?.(filePaths.length);
  const report = () =>
    control.onProgress?.({ processed, importedFiles, extractedCards, failedFiles: failedFiles.length });

  for (const fullPath of filePaths) {
    if (control.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const filename = path.basename(fullPath);
    try {
      const fStat = fs.statSync(fullPath);
      if (fStat.size === 0 || fStat.size > MAX_IMPORT_BYTES) {
        failedFiles.push({
          filename,
          reason: fStat.size === 0 ? 'File is empty' : 'File exceeds 25 MB limit'
        });
        continue;
      }
      const key = `${filename.toLowerCase()}|${fStat.size}`;
      if (existingKeys.has(key)) {
        skippedExisting++;
        continue;
      }
      if (importedFiles >= VAULT_IMPORT_FILE_CAP) {
        remainingFiles++;
        continue;
      }

      const buffer = fs.readFileSync(fullPath);
      const title =
        filename
          .replace(/\.[^.]+$/, '')
          .replace(/[_-]+/g, ' ')
          .trim() || filename;
      const item = await ingestKnowledgeDocument({
        companyId: company.id,
        title,
        docKind: inferVaultDocKindFromFilename(filename),
        filename,
        buffer
      });
      existingKeys.add(key);
      importedFiles++;

      const extraction = await extractCardsFromVaultDocument(item.id);
      if (extraction) {
        extractedCards += extraction.cards.length;
        skippedDuplicates += extraction.skippedDuplicates;
      }
    } catch (err) {
      failedFiles.push({ filename, reason: asErrorLike(err).message || 'Import failed' });
    } finally {
      processed++;
      report();
    }
  }
  if (cancelled) remainingFiles += filePaths.length - processed;

  return {
    folderPath,
    companyId: company.id,
    scannedFiles: filePaths.length,
    importedFiles,
    skippedExisting,
    failedFiles,
    extractedCards,
    skippedDuplicates,
    duplicateGroupsFound: findDuplicateKnowledgeCardGroups(company.id).length,
    remainingFiles,
    cancelled
  };
}
