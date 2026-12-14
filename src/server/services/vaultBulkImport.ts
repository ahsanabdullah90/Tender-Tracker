import fs from 'fs';
import path from 'path';
import type { VaultBulkImportResult } from '../../shared/vaultOnboardingTypes.js';
import { asErrorLike } from '../../shared/errors.js';
import { findDuplicateKnowledgeCardGroups, getCompanyById, listCompanies, listKnowledgeItems } from '../db/index.js';
import { inferVaultDocKindFromFilename } from '../domain/vaultReadiness.js';
import { oneDriveRoot } from './bidFolderSettings.js';
import { ingestKnowledgeDocument } from './ragService.js';
import { extractCardsFromVaultDocument } from './vaultCardExtractor.js';

const SUPPORTED_EXTS = new Set(['.pdf', '.docx', '.txt', '.md', '.png', '.jpg', '.jpeg', '.webp']);
const MAX_IMPORT_BYTES = 25 * 1024 * 1024;

export class VaultImportError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404
  ) {
    super(message);
    this.name = 'VaultImportError';
  }
}

export function defaultVaultFolder(): string {
  return path.join(oneDriveRoot(), 'DNK Work', 'Firm Vault');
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

/**
 * Batch-ingests supported Firm Vault files from a local or OneDrive folder for a company,
 * extracts unverified Knowledge Cards into the Review & Confirm queue, and reports
 * duplicate card groups detected.
 */
export async function importVaultFolder(params: {
  folderPath?: string;
  companyId?: string;
}): Promise<VaultBulkImportResult> {
  const folderPath = (params.folderPath?.trim() || defaultVaultFolder()).trim();
  if (!path.isAbsolute(folderPath)) {
    throw new VaultImportError('Folder path must be an absolute path.', 400);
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

  const existingItems = listKnowledgeItems(company.id);
  const existingKeys = new Set(existingItems.map(i => `${i.filename.toLowerCase()}|${i.size_bytes}`));

  const filePaths = collectSupportedFiles(folderPath);
  let importedFiles = 0;
  let skippedExisting = 0;
  let extractedCards = 0;
  let skippedDuplicates = 0;
  const failedFiles: Array<{ filename: string; reason: string }> = [];

  for (const fullPath of filePaths) {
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

      const buffer = fs.readFileSync(fullPath);
      const title =
        filename
          .replace(/\.[^.]+$/, '')
          .replace(/[_-]+/g, ' ')
          .trim() || filename;
      const docKind = inferVaultDocKindFromFilename(filename);
      const item = await ingestKnowledgeDocument({
        companyId: company.id,
        title,
        docKind,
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
    }
  }

  const duplicateGroupsFound = findDuplicateKnowledgeCardGroups(company.id).length;

  return {
    folderPath,
    companyId: company.id,
    scannedFiles: filePaths.length,
    importedFiles,
    skippedExisting,
    failedFiles,
    extractedCards,
    skippedDuplicates,
    duplicateGroupsFound
  };
}
