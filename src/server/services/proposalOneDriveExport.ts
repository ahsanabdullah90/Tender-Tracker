import fs from 'fs';
import path from 'path';
import type { ProposalOneDriveExportResult } from '../../shared/bidControlTypes.js';
import { getProposalDraftById, getTenderById } from '../db/index.js';
import { defaultBidFolderSync } from './bidFolderSync.js';

function sanitizeFileSegment(value: string): string {
  return value
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70);
}

/**
 * Picks `<base> - v1.<ext>`, incrementing `v2`, `v3`, ... if a file already exists so
 * operator-edited files in OneDrive are never overwritten.
 */
function nextVersionedPath(dir: string, baseName: string, ext: string): string {
  let version = 1;
  while (version < 500) {
    const candidate = path.join(dir, `${baseName} - v${version}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
    version++;
  }
  return path.join(dir, `${baseName} - ${Date.now()}${ext}`);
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

/**
 * Exports a generated Proposal Studio draft (`.docx` / `-WORKING.docx` and/or `.xlsx`)
 * directly into the tender's active OneDrive bid folder (`Proposal Drafts/` subfolder).
 */
export async function exportProposalDraftToOneDrive(draftId: string): Promise<ProposalOneDriveExportResult> {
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

  const targetDir = path.join(folderStatus.path, 'Proposal Drafts');
  fs.mkdirSync(targetDir, { recursive: true });

  const safeTitle = sanitizeFileSegment(draft.title || draft.pack_type) || 'Proposal Pack';
  const exported: ProposalOneDriveExportResult['exported'] = [];

  const docxSource =
    draft.working_docx_path && fs.existsSync(draft.working_docx_path)
      ? draft.working_docx_path
      : draft.docx_path && fs.existsSync(draft.docx_path)
        ? draft.docx_path
        : null;

  if (docxSource) {
    const dest = nextVersionedPath(targetDir, safeTitle, '.docx');
    fs.copyFileSync(docxSource, dest);
    exported.push({ kind: 'docx', filename: path.basename(dest), targetPath: dest });
  }

  if (draft.xlsx_path && fs.existsSync(draft.xlsx_path)) {
    const dest = nextVersionedPath(targetDir, safeTitle, '.xlsx');
    fs.copyFileSync(draft.xlsx_path, dest);
    exported.push({ kind: 'xlsx', filename: path.basename(dest), targetPath: dest });
  }

  if (exported.length === 0) {
    throw new ProposalOneDriveExportError('No generated .docx or .xlsx files exist on disk for this draft.', 400);
  }

  return { folderPath: targetDir, exported };
}
