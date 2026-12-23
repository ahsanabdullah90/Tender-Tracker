import fs from 'fs';
import path from 'path';
import type { ProposalOneDriveExportResult } from '../../shared/bidControlTypes.js';
import type { ProposalSnapshot } from '../../shared/types.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';
import { getProposalDraftById, getTenderById, listRfpForms } from '../db/index.js';
import { fitFileName } from '../domain/bidFolderNaming.js';
import {
  OPPORTUNITY_SUBFOLDERS,
  buildProposalPackBaseName,
  buildProposalWorkingFilename,
  classifyOpportunitySubfolder,
  detectProcurementType,
  detectRequiredEvidenceSubfolders,
  resolveBidderTag,
  type ProcurementType
} from '../domain/proposalNaming.js';
import { getBidFolderSettings } from './bidFolderSettings.js';
import { defaultBidFolderSync } from './bidFolderSync.js';
import { resolveTeamContext } from './proposal/proposalShared.js';

/**
 * Picks `<base> - v1.<ext>`, incrementing `v2`, `v3`, ... if a file already exists so
 * operator-edited files in OneDrive are never overwritten.
 */
export function nextVersionedPath(dir: string, baseName: string, ext: '.docx' | '.xlsx'): string {
  let version = 1;
  while (version < 500) {
    const filename = fitFileName(dir, `${baseName} - v${version}${ext}`);
    const candidate = path.join(dir, filename);
    if (!fs.existsSync(candidate)) return candidate;
    version++;
  }
  return path.join(dir, fitFileName(dir, `${baseName} - ${Date.now()}${ext}`));
}

export class ProposalOneDriveExportError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404
  ) {
    super(message);
    this.name = 'ProposalOneDriveExportError';
  }
}

export async function resolveActiveBidFolder(tenderId: string): Promise<string | null> {
  let folderStatus = defaultBidFolderSync.getStatus(tenderId);
  if (!folderStatus.path) {
    folderStatus = await defaultBidFolderSync.makeFolder(tenderId);
  }
  if (!folderStatus.path || !fs.existsSync(folderStatus.path)) {
    return null;
  }
  return folderStatus.path;
}

/**
 * Lazily creates `03 Reference Documents\` inside the tender's active OneDrive bid folder.
 */
export async function ensureReferenceDocumentsDir(tenderId: string): Promise<string | null> {
  if (!getBidFolderSettings().enabled) return null;
  const folderPath = await resolveActiveBidFolder(tenderId);
  if (!folderPath) return null;
  const refDir = path.join(folderPath, OPPORTUNITY_SUBFOLDERS.referenceDocs);
  fs.mkdirSync(refDir, { recursive: true });
  return refDir;
}

/**
 * Exports a generated Proposal Studio draft (`.docx`, `-WORKING.docx`, and/or `.xlsx`)
 * into the tender's active OneDrive bid folder (`02 Internal Analysis\` or `04 Submission Package\`).
 * Lazily creates requirement-driven `Evidence\` subfolders under `04 Submission Package\`.
 */
export async function exportProposalDraftToOneDrive(
  draftId: string,
  options: { procurementType?: ProcurementType; workingOnly?: boolean } = {}
): Promise<ProposalOneDriveExportResult> {
  const draft = getProposalDraftById(draftId);
  if (!draft) throw new ProposalOneDriveExportError('Proposal draft not found', 404);

  const tender = getTenderById(draft.tender_id);
  if (!tender) throw new ProposalOneDriveExportError('Tender not found', 404);

  let folderStatus = defaultBidFolderSync.getStatus(tender.id);
  if (!folderStatus.path) {
    folderStatus = await defaultBidFolderSync.makeFolder(tender.id);
  }
  if (!folderStatus.path || !fs.existsSync(folderStatus.path)) {
    throw new ProposalOneDriveExportError(
      folderStatus.message || 'OneDrive bid folders are not enabled or no folder is available for this bid.',
      400
    );
  }

  const subfolder = classifyOpportunitySubfolder(draft.pack_type, draft.title);
  const targetDir = path.join(folderStatus.path, subfolder);
  fs.mkdirSync(targetDir, { recursive: true });

  const forms = listRfpForms(tender.id);
  const { lead, verifiedCards } = resolveTeamContext(tender.id);

  if (subfolder === OPPORTUNITY_SUBFOLDERS.submissionPackage) {
    const evidenceSubs = detectRequiredEvidenceSubfolders({
      packType: draft.pack_type,
      forms,
      tender,
      verifiedCards
    });
    for (const ev of evidenceSubs) {
      fs.mkdirSync(path.join(targetDir, 'Evidence', ev), { recursive: true });
    }
  }

  const procurementType = detectProcurementType(tender, forms, options.procurementType);
  const baseName = buildProposalPackBaseName({
    packType: draft.pack_type,
    procurementType,
    bidderTag: resolveBidderTag(lead),
    customTitle: draft.title
  });
  const exported: ProposalOneDriveExportResult['exported'] = [];

  if (!options.workingOnly && draft.docx_path && fs.existsSync(draft.docx_path)) {
    const dest = nextVersionedPath(targetDir, baseName, '.docx');
    fs.copyFileSync(draft.docx_path, dest);
    exported.push({ kind: 'docx', filename: path.basename(dest), targetPath: dest });
  }

  if (draft.working_docx_path && fs.existsSync(draft.working_docx_path)) {
    const workingName = fitFileName(targetDir, buildProposalWorkingFilename(baseName));
    const workingDest = path.join(targetDir, workingName);
    try {
      fs.copyFileSync(draft.working_docx_path, workingDest, fs.constants.COPYFILE_EXCL);
      exported.push({ kind: 'docx', filename: path.basename(workingDest), targetPath: workingDest });
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      // Never overwrite an existing -WORKING.docx in OneDrive
      if (err?.code !== 'EEXIST') throw err;
    }
  }

  if (!options.workingOnly && draft.xlsx_path && fs.existsSync(draft.xlsx_path)) {
    const dest = nextVersionedPath(targetDir, baseName, '.xlsx');
    fs.copyFileSync(draft.xlsx_path, dest);
    exported.push({ kind: 'xlsx', filename: path.basename(dest), targetPath: dest });
  }

  if (exported.length === 0 && !options.workingOnly) {
    throw new ProposalOneDriveExportError('No generated .docx or .xlsx files exist on disk for this draft.', 400);
  }

  return { folderPath: targetDir, exported };
}

/**
 * Auto-saves a draft to the tender's active OneDrive bid folder when OneDrive bid folders are enabled.
 * Falls back silently to local `data/proposals/` when bid folders are disabled or unavailable.
 */
export async function tryAutoSaveProposalDraftToOneDrive(
  draftId: string,
  options: { procurementType?: ProcurementType; workingOnly?: boolean } = {}
): Promise<ProposalOneDriveExportResult | null> {
  if (!getBidFolderSettings().enabled) return null;
  try {
    return await exportProposalDraftToOneDrive(draftId, options);
  } catch (err) {
    reportIgnoredError('ProposalAutoSave', err);
    return null;
  }
}

/**
 * Copies frozen snapshot files into `04 Submission Package\Frozen-<YYYY-MM-DD>\`
 * when OneDrive bid folders are enabled. Never overwrites existing frozen files.
 */
export async function exportFrozenSnapshotToOneDrive(
  tenderId: string,
  snapshot: ProposalSnapshot,
  dateStr?: string
): Promise<string | null> {
  if (!getBidFolderSettings().enabled) return null;
  try {
    const folderPath = await resolveActiveBidFolder(tenderId);
    if (!folderPath) return null;
    const stamp = dateStr || new Date().toISOString().slice(0, 10);
    const frozenDir = path.join(folderPath, OPPORTUNITY_SUBFOLDERS.submissionPackage, `Frozen-${stamp}`);
    fs.mkdirSync(frozenDir, { recursive: true });
    for (const file of snapshot.files) {
      if (!file.path || !fs.existsSync(file.path)) continue;
      const dest = path.join(frozenDir, fitFileName(frozenDir, path.basename(file.path)));
      try {
        fs.copyFileSync(file.path, dest, fs.constants.COPYFILE_EXCL);
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        if (err?.code !== 'EEXIST') throw err;
      }
    }
    return frozenDir;
  } catch (err) {
    reportIgnoredError('ProposalFrozenSnapshotOneDrive', err);
    return null;
  }
}
