import type { CompanyProfile, Tender } from '../../../shared/types.js';
import { buildZipBuffer } from '../../domain/zipArchive.js';
import { writeBufferAtomically } from './proposalShared.js';

/** Zero-dependency OOXML (.xlsx) A4 Financial Framework writer for Proposal Studio. */

type CellValue = string | number | { formula: string } | null | undefined;

export interface SheetRow {
  cells: CellValue[];
  bold?: boolean;
}

export interface SheetDef {
  name: string;
  colWidths: number[];
  rows: SheetRow[];
}

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/** Strip illegal XML 1.0 control characters and escape XML entities. */
function escapeXml(raw: string): string {
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0xfffe && code !== 0xffff)) {
      clean += raw[i];
    }
  }
  return clean
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(index1Based: number): string {
  let n = index1Based;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function renderCellXml(ref: string, value: CellValue, bold: boolean): string {
  if (value === null || value === undefined) return '';
  const styleAttr = bold ? ' s="1"' : '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return `<c r="${ref}"${styleAttr}><v>${value}</v></c>`;
  }
  if (typeof value === 'object' && 'formula' in value) {
    const formula = value.formula.startsWith('=') ? value.formula.slice(1) : value.formula;
    return `<c r="${ref}"${styleAttr}><f>${escapeXml(formula)}</f></c>`;
  }
  return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function buildWorksheetXml(sheet: SheetDef): string {
  const colsXml = sheet.colWidths
    .map((width, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${width}" customWidth="1"/>`)
    .join('');

  const rowsXml = sheet.rows
    .map((row, rowIdx) => {
      const rNum = rowIdx + 1;
      const cellsXml = row.cells
        .map((val, colIdx) => renderCellXml(`${colLetter(colIdx + 1)}${rNum}`, val, Boolean(row.bold)))
        .join('');
      return cellsXml ? `<row r="${rNum}">${cellsXml}</row>` : `<row r="${rNum}"/>`;
    })
    .join('');

  return [
    XML_HEADER,
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>',
    `<cols>${colsXml}</cols>`,
    `<sheetData>${rowsXml}</sheetData>`,
    '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>',
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>',
    '</worksheet>'
  ].join('');
}

function buildContentTypesXml(sheetCount: number): string {
  const sheetOverrides = Array.from(
    { length: sheetCount },
    (_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  ).join('');
  return [
    XML_HEADER,
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    sheetOverrides,
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    '</Types>'
  ].join('');
}

function buildRootRelsXml(): string {
  return [
    XML_HEADER,
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>',
    '</Relationships>'
  ].join('');
}

function buildCorePropsXml(creator: string, isoTimestamp: string): string {
  return [
    XML_HEADER,
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `<dc:creator>${escapeXml(creator)}</dc:creator>`,
    `<dcterms:created xsi:type="dcterms:W3CDTF">${isoTimestamp}</dcterms:created>`,
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${isoTimestamp}</dcterms:modified>`,
    '</cp:coreProperties>'
  ].join('');
}

function buildAppPropsXml(): string {
  return [
    XML_HEADER,
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">',
    '<Application>Tender Tracker Proposal Studio</Application>',
    '</Properties>'
  ].join('');
}

function buildWorkbookXml(sheets: SheetDef[]): string {
  const sheetsXml = sheets
    .map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  return [
    XML_HEADER,
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    `<sheets>${sheetsXml}</sheets>`,
    '<calcPr calcId="191029" fullCalcOnLoad="1"/>',
    '</workbook>'
  ].join('');
}

function buildWorkbookRelsXml(sheetCount: number): string {
  const sheetRels = Array.from(
    { length: sheetCount },
    (_, i) =>
      `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
  ).join('');
  return [
    XML_HEADER,
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    sheetRels,
    `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    '</Relationships>'
  ].join('');
}

function buildStylesXml(): string {
  return [
    XML_HEADER,
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<fonts count="2">',
    '<font><sz val="11"/><name val="Calibri"/></font>',
    '<font><b/><sz val="11"/><name val="Calibri"/></font>',
    '</fonts>',
    '<fills count="2">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '</fills>',
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="2">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '</cellXfs>',
    '</styleSheet>'
  ].join('');
}

export function buildWorkbookBuffer(sheets: SheetDef[], creator: string): Buffer {
  const isoNow = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const entries = [
    { archivePath: '[Content_Types].xml', data: Buffer.from(buildContentTypesXml(sheets.length), 'utf8') },
    { archivePath: '_rels/.rels', data: Buffer.from(buildRootRelsXml(), 'utf8') },
    { archivePath: 'docProps/core.xml', data: Buffer.from(buildCorePropsXml(creator, isoNow), 'utf8') },
    { archivePath: 'docProps/app.xml', data: Buffer.from(buildAppPropsXml(), 'utf8') },
    { archivePath: 'xl/workbook.xml', data: Buffer.from(buildWorkbookXml(sheets), 'utf8') },
    { archivePath: 'xl/_rels/workbook.xml.rels', data: Buffer.from(buildWorkbookRelsXml(sheets.length), 'utf8') },
    { archivePath: 'xl/styles.xml', data: Buffer.from(buildStylesXml(), 'utf8') },
    ...sheets.map((sheet, idx) => ({
      archivePath: `xl/worksheets/sheet${idx + 1}.xml`,
      data: Buffer.from(buildWorksheetXml(sheet), 'utf8')
    }))
  ];
  return buildZipBuffer(entries);
}

/**
 * Generates an A4-formatted Excel Financial Framework (.xlsx).
 * Deliberately leaves all unit rate and figure cells BLANK (null) for operator entry.
 */
export async function writeFinancialFrameworkXlsx(params: {
  destPath: string;
  tender: Tender;
  lead: CompanyProfile | null;
  allMembers: Array<{ company: CompanyProfile; role: 'lead' | 'jv_partner' }>;
}): Promise<string> {
  const creator = params.lead?.legal_name || 'Tender Tracker Proposal Studio';
  const leadShort = params.lead?.short_name || 'Lead Bidder';
  const jvShort = params.allMembers.find(m => m.role === 'jv_partner')?.company.short_name || leadShort;

  const summarySheet: SheetDef = {
    name: 'Summary',
    colWidths: [12, 42, 48, 22],
    rows: [
      { cells: ['FINANCIAL PROPOSAL FRAMEWORK — SUMMARY (A4)'] },
      { cells: [`Opportunity: ${params.tender.title}`] },
      {
        cells: [
          `Lead Bidder: ${params.lead?.legal_name || '[ACTION REQUIRED: Assign Lead Bidder]'} | Ref: ${params.tender.reference_no || 'N/A'}`
        ]
      },
      { cells: [] },
      {
        bold: true,
        cells: ['Code', 'Cost Head', 'Guidance / Notes (Enter figures on detail sheets)', 'Total (PKR)']
      },
      {
        cells: [
          'A',
          'Personnel & Remuneration',
          'Enter person-months and unit rates on Personnel sheet',
          { formula: "='Personnel & Remuneration'!F11" }
        ]
      },
      {
        cells: [
          'B',
          'Reimbursables & Direct Expenses',
          'Enter quantities and unit costs on Reimbursables sheet',
          { formula: "='Reimbursables & Taxes'!F12" }
        ]
      },
      {
        bold: true,
        cells: [
          '',
          'GRAND TOTAL (EXCLUDING / INCLUDING APPLICABLE TAXES AS PER RFP)',
          'Verify tax treatment (GST/PST/SRB/KPRA) before submission',
          { formula: 'SUM(D6:D7)' }
        ]
      }
    ]
  };

  const sampleRoles: Array<[string, string, string]> = [
    ['1', 'Team Leader / Project Director', leadShort],
    ['2', 'Technical Specialist / Lead Engineer', leadShort],
    ['3', 'Procurement / Compliance Coordinator', jvShort],
    ['4', 'Field / Quality Assurance Expert', jvShort],
    ['5', 'Support / Analyst Staff', leadShort]
  ];

  const personnelSheet: SheetDef = {
    name: 'Personnel & Remuneration',
    colWidths: [8, 32, 24, 16, 20, 22],
    rows: [
      { cells: ['A. PERSONNEL & REMUNERATION SCHEDULE'] },
      {
        cells: [
          'Guidance: Enter Person-Months (Col D) and Monthly Rate in PKR (Col E). Rate cells are intentionally blank.'
        ]
      },
      { cells: [] },
      {
        bold: true,
        cells: ['Sr #', 'Key Expert / Position', 'Bid Team Member', 'Person-Months', 'Unit Rate (PKR)', 'Amount (PKR)']
      },
      ...sampleRoles.map(([sr, role, firm], idx) => {
        const rNum = 5 + idx;
        return {
          cells: [
            sr,
            role,
            firm,
            null,
            null, // Strictly blank rate cell
            { formula: `IF(AND(ISNUMBER(D${rNum}),ISNUMBER(E${rNum})),D${rNum}*E${rNum},0)` }
          ]
        };
      }),
      { cells: [] },
      { bold: true, cells: ['', 'SUB-TOTAL PERSONNEL (A)', '', '', '', { formula: 'SUM(F5:F9)' }] }
    ]
  };

  const heads: Array<[string, string, string]> = [
    ['1', 'Inter-City Travel & Per Diem', 'Trips'],
    ['2', 'Local Transport & Field Logistics', 'Months'],
    ['3', 'Report Printing, Binding & Submission Copies', 'Lump Sum'],
    ['4', 'Workshop / Training / Stakeholder Consultation', 'Events'],
    ['5', 'Equipment / Software / Field Testing Kits', 'Lump Sum'],
    ['6', 'Applicable Provincial / Federal Sales Tax (PRA/SRB/KPRA/GST)', '% / PKR']
  ];

  const reimbSheet: SheetDef = {
    name: 'Reimbursables & Taxes',
    colWidths: [8, 36, 14, 14, 20, 22],
    rows: [
      { cells: ['B. REIMBURSABLES, LOGISTICS & TAX HEADS'] },
      { cells: ['Guidance: Enter Quantity (Col D) and Unit Cost in PKR (Col E). Leave unused rows blank.'] },
      { cells: [] },
      {
        bold: true,
        cells: ['Sr #', 'Cost Head / Reimbursable Item', 'Unit', 'Quantity', 'Unit Rate (PKR)', 'Amount (PKR)']
      },
      ...heads.map(([sr, item, unit], idx) => {
        const rNum = 5 + idx;
        return {
          cells: [
            sr,
            item,
            unit,
            null,
            null, // Strictly blank rate cell
            { formula: `IF(AND(ISNUMBER(D${rNum}),ISNUMBER(E${rNum})),D${rNum}*E${rNum},0)` }
          ]
        };
      }),
      { cells: [] },
      { bold: true, cells: ['', 'SUB-TOTAL REIMBURSABLES & TAXES (B)', '', '', '', { formula: 'SUM(F5:F10)' }] }
    ]
  };

  const xlsxBuf = buildWorkbookBuffer([summarySheet, personnelSheet, reimbSheet], creator);
  return writeBufferAtomically(params.destPath, xlsxBuf);
}
