import type ExcelJS from 'exceljs';
import type { CompanyProfile, Tender } from '../../../shared/types.js';
import { writeBufferAtomically } from './proposalShared.js';

/** Excel (.xlsx) A4 Financial Framework writer for Proposal Studio. */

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
  const excelMod = await import('exceljs');
  const ExcelJS = (excelMod.default ?? excelMod) as typeof import('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = params.lead?.legal_name || 'Tender Tracker Proposal Studio';
  workbook.created = new Date();

  const setupA4 = (sheet: ExcelJS.Worksheet) => {
    sheet.pageSetup = {
      paperSize: 9, // A4
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 }
    };
  };

  // 1. Summary Sheet
  const summary = workbook.addWorksheet('Summary');
  setupA4(summary);
  summary.columns = [
    { key: 'code', width: 12 },
    { key: 'head', width: 42 },
    { key: 'guidance', width: 48 },
    { key: 'amount', width: 22 }
  ];
  summary.addRow(['FINANCIAL PROPOSAL FRAMEWORK — SUMMARY (A4)']);
  summary.addRow([`Opportunity: ${params.tender.title}`]);
  summary.addRow([
    `Lead Bidder: ${params.lead?.legal_name || '[ACTION REQUIRED: Assign Lead Bidder]'} | Ref: ${params.tender.reference_no || 'N/A'}`
  ]);
  summary.addRow([]);
  const sumHeader = summary.addRow([
    'Code',
    'Cost Head',
    'Guidance / Notes (Enter figures on detail sheets)',
    'Total (PKR)'
  ]);
  sumHeader.font = { bold: true };
  summary.addRow([
    'A',
    'Personnel & Remuneration',
    'Enter person-months and unit rates on Personnel sheet',
    { formula: "='Personnel & Remuneration'!F11" }
  ]);
  summary.addRow([
    'B',
    'Reimbursables & Direct Expenses',
    'Enter quantities and unit costs on Reimbursables sheet',
    { formula: "='Reimbursables & Taxes'!F12" }
  ]);
  const totalRow = summary.addRow([
    '',
    'GRAND TOTAL (EXCLUDING / INCLUDING APPLICABLE TAXES AS PER RFP)',
    'Verify tax treatment (GST/PST/SRB/KPRA) before submission',
    { formula: 'SUM(D6:D7)' }
  ]);
  totalRow.font = { bold: true };

  // 2. Personnel & Remuneration Sheet (Rates strictly NULL)
  const personnel = workbook.addWorksheet('Personnel & Remuneration');
  setupA4(personnel);
  personnel.columns = [
    { key: 'sr', width: 8 },
    { key: 'role', width: 32 },
    { key: 'firm', width: 24 },
    { key: 'pm', width: 16 },
    { key: 'rate', width: 20 },
    { key: 'total', width: 22 }
  ];
  personnel.addRow(['A. PERSONNEL & REMUNERATION SCHEDULE']);
  personnel.addRow([
    'Guidance: Enter Person-Months (Col D) and Monthly Rate in PKR (Col E). Rate cells are intentionally blank.'
  ]);
  personnel.addRow([]);
  const pHeader = personnel.addRow([
    'Sr #',
    'Key Expert / Position',
    'Bid Team Member',
    'Person-Months',
    'Unit Rate (PKR)',
    'Amount (PKR)'
  ]);
  pHeader.font = { bold: true };

  const leadShort = params.lead?.short_name || 'Lead Bidder';
  const jvShort = params.allMembers.find(m => m.role === 'jv_partner')?.company.short_name || leadShort;
  const sampleRoles = [
    ['1', 'Team Leader / Project Director', leadShort],
    ['2', 'Technical Specialist / Lead Engineer', leadShort],
    ['3', 'Procurement / Compliance Coordinator', jvShort],
    ['4', 'Field / Quality Assurance Expert', jvShort],
    ['5', 'Support / Analyst Staff', leadShort]
  ];
  for (let i = 0; i < sampleRoles.length; i++) {
    const rNum = 5 + i;
    personnel.addRow([
      sampleRoles[i][0],
      sampleRoles[i][1],
      sampleRoles[i][2],
      null,
      null, // Strictly blank rate cell
      { formula: `IF(AND(ISNUMBER(D${rNum}),ISNUMBER(E${rNum})),D${rNum}*E${rNum},0)` }
    ]);
  }
  personnel.addRow([]);
  const pTotal = personnel.addRow(['', 'SUB-TOTAL PERSONNEL (A)', '', '', '', { formula: 'SUM(F5:F9)' }]);
  pTotal.font = { bold: true };

  // 3. Reimbursables & Taxes Sheet (Rates strictly NULL)
  const reimb = workbook.addWorksheet('Reimbursables & Taxes');
  setupA4(reimb);
  reimb.columns = [
    { key: 'sr', width: 8 },
    { key: 'item', width: 36 },
    { key: 'unit', width: 14 },
    { key: 'qty', width: 14 },
    { key: 'rate', width: 20 },
    { key: 'total', width: 22 }
  ];
  reimb.addRow(['B. REIMBURSABLES, LOGISTICS & TAX HEADS']);
  reimb.addRow(['Guidance: Enter Quantity (Col D) and Unit Cost in PKR (Col E). Leave unused rows blank.']);
  reimb.addRow([]);
  const rHeader = reimb.addRow([
    'Sr #',
    'Cost Head / Reimbursable Item',
    'Unit',
    'Quantity',
    'Unit Rate (PKR)',
    'Amount (PKR)'
  ]);
  rHeader.font = { bold: true };
  const heads = [
    ['1', 'Inter-City Travel & Per Diem', 'Trips'],
    ['2', 'Local Transport & Field Logistics', 'Months'],
    ['3', 'Report Printing, Binding & Submission Copies', 'Lump Sum'],
    ['4', 'Workshop / Training / Stakeholder Consultation', 'Events'],
    ['5', 'Equipment / Software / Field Testing Kits', 'Lump Sum'],
    ['6', 'Applicable Provincial / Federal Sales Tax (PRA/SRB/KPRA/GST)', '% / PKR']
  ];
  for (let i = 0; i < heads.length; i++) {
    const rNum = 5 + i;
    reimb.addRow([
      heads[i][0],
      heads[i][1],
      heads[i][2],
      null,
      null, // Strictly blank rate cell
      { formula: `IF(AND(ISNUMBER(D${rNum}),ISNUMBER(E${rNum})),D${rNum}*E${rNum},0)` }
    ]);
  }
  reimb.addRow([]);
  const rTotal = reimb.addRow(['', 'SUB-TOTAL REIMBURSABLES & TAXES (B)', '', '', '', { formula: 'SUM(F5:F10)' }]);
  rTotal.font = { bold: true };

  const xlsxBuf = Buffer.from(await workbook.xlsx.writeBuffer());
  return writeBufferAtomically(params.destPath, xlsxBuf);
}
