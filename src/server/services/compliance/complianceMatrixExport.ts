import fs from 'fs';
import path from 'path';
import { getTenderById } from '../../db/index.js';
import { OPPORTUNITY_SUBFOLDERS, resolveBidderTag, sanitizeFileSegment } from '../../domain/proposalNaming.js';
import {
  COVERAGE_STATUS_LABELS,
  REQUIREMENT_CATEGORY_LABELS,
  type ComplianceMatrix
} from '../../../shared/requirementTypes.js';
import { getBidFolderSettings } from '../bidFolderSettings.js';
import { nextVersionedPath, resolveActiveBidFolder } from '../proposalOneDriveExport.js';
import { buildWorkbookBuffer, type SheetDef } from '../proposal/proposalXlsx.js';
import { resolveTeamContext, writeBufferAtomically } from '../proposal/proposalShared.js';
import { buildComplianceMatrix } from './complianceMatrixService.js';

/** The matrix as an Excel workbook: a Matrix sheet (one line per requirement) and a Summary sheet. */
export function buildComplianceMatrixWorkbook(
  matrix: ComplianceMatrix,
  tender: { title: string; reference_no?: string | null },
  bidder: string
): Buffer {
  const s = matrix.summary;
  const summary: SheetDef = {
    name: 'Summary',
    colWidths: [26, 60],
    rows: [
      { bold: true, cells: ['COMPLIANCE MATRIX'] },
      { cells: ['Opportunity', tender.title] },
      { cells: ['Reference', tender.reference_no || 'N/A'] },
      { cells: ['Bidder', bidder] },
      { cells: ['Requirements', s.total] },
      { cells: ['Covered', s.covered] },
      { cells: ['Partial', s.partial] },
      { cells: ['Missing', s.missing] },
      {
        cells: [
          'Draft proposal',
          matrix.has_draft ? 'Matched against the latest draft' : 'No draft yet: matched against the Vault only'
        ]
      },
      {
        cells: [
          'RFP reading',
          matrix.reading
            ? `Read ${matrix.reading.pages_read} of ${matrix.reading.pages_total} pages` +
              (matrix.reading.complete
                ? ''
                : ` (incomplete: ${matrix.reading.parts_read} of ${matrix.reading.parts_total} parts, read again)`)
            : 'Lines typed by hand only'
        ]
      },
      { cells: ['Status is what the operator set; "(auto)" marks a computed one that nobody has confirmed.'] }
    ]
  };
  const lines: SheetDef = {
    name: 'Matrix',
    colWidths: [6, 12, 14, 70, 11, 9, 26, 12, 30, 44, 40],
    rows: [
      {
        bold: true,
        cells: [
          'No.',
          'Type',
          'Category',
          'Requirement',
          'Mandatory',
          'Marks',
          'RFP page',
          'Status',
          'Proposal section',
          'Evidence (Vault)',
          'Note'
        ]
      },
      ...matrix.rows.map((r, i) => ({
        cells: [
          i + 1,
          r.kind === 'criterion' ? 'Criterion' : 'Requirement',
          REQUIREMENT_CATEGORY_LABELS[r.category],
          r.text,
          r.mandatory ? 'Yes' : 'No',
          r.points,
          r.source,
          r.status_override ? COVERAGE_STATUS_LABELS[r.status] : `${COVERAGE_STATUS_LABELS[r.status]} (auto)`,
          r.section ?? '',
          r.evidence.map(e => e.label).join('; '),
          r.from_earlier ? `From the earlier reading. ${r.note}`.trim() : r.note
        ]
      }))
    ]
  };
  return buildWorkbookBuffer([lines, summary], bidder);
}

export class ComplianceExportError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404
  ) {
    super(message);
  }
}

export interface ComplianceExportResult {
  buffer: Buffer;
  filename: string;
  /** Where the copy was saved in the OneDrive bid folder, or null when bid folders are off. */
  savedTo: string | null;
}

/** Builds the workbook and, when OneDrive bid folders are on, saves a versioned copy in `02 Internal Analysis`. */
export async function exportComplianceMatrix(tenderId: string): Promise<ComplianceExportResult> {
  const tender = getTenderById(tenderId);
  if (!tender) throw new ComplianceExportError('Tender not found', 404);
  const matrix = buildComplianceMatrix(tenderId);
  if (matrix.rows.length === 0) {
    throw new ComplianceExportError('There are no requirements to export. Read the RFP first.', 400);
  }
  const { lead } = resolveTeamContext(tenderId);
  const tag = resolveBidderTag(lead);
  const buffer = buildComplianceMatrixWorkbook(matrix, tender, lead?.legal_name || tag);
  const baseName = `Compliance Matrix - ${sanitizeFileSegment(tag, 24) || 'Bidder'}`;

  let savedTo: string | null = null;
  if (getBidFolderSettings().enabled) {
    const folder = await resolveActiveBidFolder(tenderId);
    if (folder) {
      const dir = path.join(folder, OPPORTUNITY_SUBFOLDERS.internalAnalysis);
      fs.mkdirSync(dir, { recursive: true });
      savedTo = writeBufferAtomically(nextVersionedPath(dir, baseName, '.xlsx'), buffer);
    }
  }
  return { buffer, filename: `${baseName}.xlsx`, savedTo };
}
