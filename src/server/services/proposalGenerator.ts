import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from 'docx';
import ExcelJS from 'exceljs';
import {
  PROPOSALS_DIR,
  createProposalDraft,
  createProposalSnapshot,
  getAppSetting,
  getCompanyById,
  getDeepSeekApiKey,
  getGeminiApiKey,
  getNextDraftVersion,
  getProposalDraftById,
  getTenderBidTeam,
  getTenderById,
  listKnowledgeCards,
  listProposalDrafts,
  listRfpForms,
  updateProposalDraft
} from '../db/index.js';
import { callTextAiCompletion } from './textAiClient.js';
import { getAiClient, generateWithFallback, hasTextAiEngine } from './ocrService.js';
import { tryConsumeDailyAiText } from './ingestBudget.js';
import { retrieveTopChunks } from './ragService.js';
import type {
  CompanyProfile,
  GapReport,
  KnowledgeCard,
  ProposalDraft,
  ProposalOutlineSection,
  ProposalPackType,
  ProposalSnapshot,
  RfpPrescribedForm,
  Tender
} from '../../shared/types.js';
import { asErrorLike } from '../../shared/errors.js';

const PACK_TITLES: Record<ProposalPackType, string> = {
  pack1_gonogo: 'Pack 1 — Go/No-Go & Compliance Matrix',
  pack2_queries: 'Pack 2 — Pre-Bid Clarification Queries',
  pack3_technical: 'Pack 3 — Technical Proposal',
  pack4_declarations: 'Pack 4 — Submission Letter & Declarations',
  financial_framework: 'Financial Framework (A4)',
  custom_document: 'Custom Proposal Document'
};

function ensureTenderProposalDir(tenderId: string): string {
  const dir = path.join(PROPOSALS_DIR, tenderId.replace(/[^a-zA-Z0-9_-]/g, '_'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isCardExpired(card: KnowledgeCard): boolean {
  if (card.card_type !== 'statutory_proof' || !card.valid_until) return false;
  const ts = Date.parse(card.valid_until);
  return !Number.isNaN(ts) && ts < Date.now();
}

function resolveTeamContext(tenderId: string): {
  lead: CompanyProfile | null;
  jvPartners: CompanyProfile[];
  allMembers: Array<{ company: CompanyProfile; role: 'lead' | 'jv_partner' }>;
  verifiedCards: KnowledgeCard[];
} {
  const team = getTenderBidTeam(tenderId);
  const allMembers: Array<{ company: CompanyProfile; role: 'lead' | 'jv_partner' }> = [];
  for (const m of team) {
    const comp = getCompanyById(m.company_id);
    if (comp) allMembers.push({ company: comp, role: m.role });
  }
  const lead = allMembers.find(m => m.role === 'lead')?.company ?? allMembers[0]?.company ?? null;
  const jvPartners = allMembers.filter(m => m.role === 'jv_partner').map(m => m.company);
  const companyIds = allMembers.map(m => m.company.id);
  const verifiedCards =
    companyIds.length > 0 ? listKnowledgeCards({ companyIds, verifiedOnly: true }).filter(c => !isCardExpired(c)) : [];
  return { lead, jvPartners, allMembers, verifiedCards };
}

function buildLetterheadHeader(lead: CompanyProfile | null): Header {
  const children: Paragraph[] = [];

  if (lead?.logo_path && fs.existsSync(lead.logo_path) && /\.(png|jpe?g)$/i.test(lead.logo_path)) {
    try {
      const imgBuf = fs.readFileSync(lead.logo_path);
      children.push(
        new Paragraph({
          children: [
            new ImageRun({
              data: imgBuf,
              transformation: { width: 110, height: 36 },
              type: /\.png$/i.test(lead.logo_path) ? 'png' : 'jpg'
            })
          ]
        })
      );
    } catch {
      // Ignore unreadable logo
    }
  }

  const firmTitle = lead?.legal_name || '[ACTION REQUIRED: Assign Lead Bidder in Firm Vault]';
  const metaLine = lead
    ? [lead.ntn ? `NTN: ${lead.ntn}` : '', lead.secp_no ? `SECP: ${lead.secp_no}` : '', lead.registered_address || '']
        .filter(Boolean)
        .join(' | ')
    : 'Company profile not yet configured';

  children.push(
    new Paragraph({
      alignment: AlignmentType.RIGHT,
      children: [new TextRun({ text: firmTitle, bold: true, size: 20, color: '1F3A5F' })]
    }),
    new Paragraph({
      alignment: AlignmentType.RIGHT,
      children: [new TextRun({ text: metaLine, size: 16, color: '555555' })]
    })
  );

  return new Header({ children });
}

function buildFooter(tender: Tender): Footer {
  return new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new TextRun({
            text: `${tender.reference_no || tender.id} — Confidential Bid Document | Page `,
            size: 16,
            color: '666666'
          }),
          new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '666666' })
        ]
      })
    ]
  });
}

function parseInlineTextRuns(text: string, baseColor: string = '111827', forceBold: boolean = false): TextRun[] {
  const runs: TextRun[] = [];
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      runs.push(new TextRun({ text: part.slice(2, -2), size: 22, bold: true, color: baseColor }));
    } else {
      runs.push(new TextRun({ text: part, size: 22, bold: forceBold, color: baseColor }));
    }
  }
  return runs.length > 0 ? runs : [new TextRun({ text, size: 22, bold: forceBold, color: baseColor })];
}

function isMarkdownTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.slice(1, -1).includes('|');
}

function isMarkdownSeparatorRow(line: string): boolean {
  return /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(line.trim());
}

function markdownToDocxBlocks(markdown: string): Array<Paragraph | Table> {
  const blocks: Array<Paragraph | Table> = [];
  const lines = markdown.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (!line.trim()) {
      blocks.push(new Paragraph({ text: '' }));
      continue;
    }

    if (isMarkdownTableRow(line)) {
      const tableLines: string[] = [];
      while (i < lines.length && isMarkdownTableRow(lines[i])) {
        tableLines.push(lines[i].trim());
        i++;
      }
      i--; // step back so loop increment lands on next line
      const dataRows = tableLines.filter(r => !isMarkdownSeparatorRow(r));
      if (dataRows.length > 0) {
        const parsedRows = dataRows.map(r =>
          r
            .slice(1, -1)
            .split('|')
            .map(c => c.trim())
        );
        const colCount = Math.max(...parsedRows.map(r => r.length));
        if (colCount > 0) {
          blocks.push(
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows: parsedRows.map(
                (cells, rowIdx) =>
                  new TableRow({
                    children: Array.from(
                      { length: colCount },
                      (_, colIdx) =>
                        new TableCell({
                          children: [
                            new Paragraph({
                              children: parseInlineTextRuns(cells[colIdx] || '', '111827', rowIdx === 0)
                            })
                          ]
                        })
                    )
                  })
              )
            })
          );
          continue;
        }
      }
    }

    if (line.startsWith('### ')) {
      blocks.push(new Paragraph({ text: line.slice(4).trim(), heading: HeadingLevel.HEADING_3 }));
    } else if (line.startsWith('## ')) {
      blocks.push(new Paragraph({ text: line.slice(3).trim(), heading: HeadingLevel.HEADING_2 }));
    } else if (line.startsWith('# ')) {
      blocks.push(new Paragraph({ text: line.slice(2).trim(), heading: HeadingLevel.HEADING_1 }));
    } else if (line.startsWith('- ') || line.startsWith('• ')) {
      blocks.push(
        new Paragraph({
          bullet: { level: 0 },
          children: parseInlineTextRuns(line.slice(2).trim())
        })
      );
    } else {
      const isAction = /\[ACTION REQUIRED:/i.test(line);
      blocks.push(
        new Paragraph({
          children: parseInlineTextRuns(line.trim(), isAction ? 'B45309' : '111827', isAction)
        })
      );
    }
  }
  return blocks;
}

function buildCredentialsTable(
  cards: KnowledgeCard[],
  membersByCompany: Map<string, { company: CompanyProfile; role: 'lead' | 'jv_partner' }>
): Table {
  const headerRow = new TableRow({
    children: ['Project / Credential', 'Member Role', 'Firm', 'Status / Metric'].map(
      label =>
        new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text: label, bold: true, size: 20 })] })]
        })
    )
  });

  const rows = cards.map(c => {
    const member = membersByCompany.get(c.company_id);
    const roleLabel = member?.role === 'jv_partner' ? 'JV Partner' : 'Lead Bidder';
    const firmLabel = member?.company.short_name || c.company_id;
    const metric = c.fields?.summary || c.valid_until || 'Verified';
    return new TableRow({
      children: [c.title, roleLabel, firmLabel, String(metric)].map(
        val =>
          new TableCell({
            children: [new Paragraph({ children: [new TextRun({ text: val, size: 19 })] })]
          })
      )
    });
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [headerRow, ...rows]
  });
}

function writeBufferAtomically(destPath: string, buffer: Buffer): string {
  const tempPath = `${destPath}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, buffer);
    fs.renameSync(tempPath, destPath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      /* temp file cleanup is best-effort */
    }
    throw err;
  }
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function writeWordDocument(params: {
  destPath: string;
  tender: Tender;
  title: string;
  lead: CompanyProfile | null;
  markdown: string;
  credentialsTableCards?: KnowledgeCard[];
  membersByCompany?: Map<string, { company: CompanyProfile; role: 'lead' | 'jv_partner' }>;
}): Promise<string> {
  const children: Array<Paragraph | Table> = [
    new Paragraph({ text: params.title, heading: HeadingLevel.TITLE }),
    new Paragraph({
      children: [
        new TextRun({
          text: `Opportunity: ${params.tender.title} (${params.tender.reference_no || 'Ref N/A'})`,
          size: 20,
          color: '374151'
        })
      ]
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `Procuring Agency: ${params.tender.organization} | Closing: ${params.tender.closing_date_formatted}`,
          size: 20,
          color: '374151'
        })
      ]
    }),
    new Paragraph({ text: '' }),
    ...markdownToDocxBlocks(params.markdown)
  ];

  if (params.credentialsTableCards && params.credentialsTableCards.length > 0 && params.membersByCompany) {
    children.push(
      new Paragraph({ text: '' }),
      new Paragraph({ text: 'Verified Credentials & JV Attribution', heading: HeadingLevel.HEADING_2 }),
      buildCredentialsTable(params.credentialsTableCards, params.membersByCompany)
    );
  }

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 }, // A4 portrait in twips
            margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 }
          }
        },
        headers: { default: buildLetterheadHeader(params.lead) },
        footers: { default: buildFooter(params.tender) },
        children
      }
    ]
  });

  const buffer = await Packer.toBuffer(doc);
  return writeBufferAtomically(params.destPath, buffer);
}

/**
 * Generates an A4-formatted Excel Financial Framework (.xlsx).
 * Deliberately leaves all unit rate and figure cells BLANK (null) for operator entry.
 */
async function writeFinancialFrameworkXlsx(params: {
  destPath: string;
  tender: Tender;
  lead: CompanyProfile | null;
  allMembers: Array<{ company: CompanyProfile; role: 'lead' | 'jv_partner' }>;
}): Promise<string> {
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

async function draftMarkdownWithAiOrFallback(params: {
  tender: Tender;
  packType: ProposalPackType;
  lead: CompanyProfile | null;
  jvPartners: CompanyProfile[];
  verifiedCards: KnowledgeCard[];
  forms: RfpPrescribedForm[];
  ragExcerpts: string;
  outline?: ProposalOutlineSection[];
}): Promise<string> {
  const { tender, packType, lead, jvPartners, verifiedCards, forms, ragExcerpts, outline } = params;
  const gapReport = tender.gap_report as GapReport | null;
  const relevantForms = forms.filter(f => f.status !== 'skip' && f.target_pack === packType);

  const deterministicBuild = (): string => {
    const sections: string[] = [];
    const leadLabel = lead ? `${lead.legal_name} (${lead.short_name})` : '[ACTION REQUIRED: Assign Lead Bidder]';
    const jvLabel = jvPartners.length > 0 ? jvPartners.map(j => j.legal_name).join(', ') : 'None (Single Entity)';

    sections.push(`# ${PACK_TITLES[packType]}`);
    sections.push(`- Lead Bidder: ${leadLabel}`);
    sections.push(`- JV Partner(s): ${jvLabel}`);

    if (relevantForms.length > 0) {
      sections.push('\n## Prescribed RFP Forms Referenced');
      for (const f of relevantForms) {
        sections.push(`- ${f.form_code}: ${f.title} (${f.source_doc}, ${f.page_range}, fidelity: ${f.fidelity})`);
      }
    }

    if (packType === 'pack1_gonogo') {
      sections.push('\n## Opportunity Bid Brief');
      if (tender.bid_brief) {
        sections.push(
          `- Bid Security: ${tender.bid_brief.bidSecurityAmount || '[ACTION REQUIRED: Verify Bid Security]'}`
        );
        sections.push(`- Tender Fee: ${tender.bid_brief.tenderFee || 'Not specified'}`);
        sections.push(`- Bid Method: ${tender.bid_brief.bidMethod || 'Standard'}`);
        sections.push(
          `- Required Registrations: ${(tender.bid_brief.requiredRegistrations || []).join(', ') || 'None extracted'}`
        );
      } else {
        sections.push('[ACTION REQUIRED: Run Extract with AI to populate structured BidBrief]');
      }
      sections.push('\n## Compliance Matrix & Verified Evidence');
      const reqs = tender.bid_brief?.requiredRegistrations || [];
      if (reqs.length === 0) {
        sections.push('- No mandatory registration tokens extracted; review RFP eligibility section manually.');
      } else {
        const allMembers = [lead, ...jvPartners].filter((c): c is CompanyProfile => Boolean(c));
        for (const req of reqs) {
          const matchedCard = verifiedCards.find(c =>
            `${c.title} ${JSON.stringify(c.fields)}`.toLowerCase().includes(req.toLowerCase())
          );
          if (matchedCard) {
            sections.push(`- ${req}: Verified Card — ${matchedCard.title} (${matchedCard.card_type})`);
          } else if (/\bntn\b/i.test(req) && allMembers.length > 0 && allMembers.every(m => Boolean(m.ntn?.trim()))) {
            sections.push(
              `- ${req}: Verified Company Profiles — NTN on file for all ${allMembers.length} bid team member(s)`
            );
          } else if (/\bsecp\b/i.test(req) && allMembers.some(m => Boolean(m.secp_no?.trim()))) {
            sections.push(`- ${req}: Verified Company Profile — SECP registration on file`);
          } else {
            sections.push(`- ${req}: [ACTION REQUIRED: Add and verify statutory_proof card for ${req}]`);
          }
        }
      }
      if (gapReport?.gaps?.length) {
        sections.push('\n## Compliance Gap Summary');
        for (const g of gapReport.gaps) {
          sections.push(`- [${g.risk_level.toUpperCase()}] ${g.area}: ${g.description} -> ${g.recommendation}`);
        }
      }
    } else if (packType === 'pack2_queries') {
      sections.push('\n## Pre-Bid Clarification Requests');
      if (gapReport?.gaps?.length) {
        gapReport.gaps.forEach((g, idx) => {
          sections.push(`${idx + 1}. Regarding ${g.area} (${g.requirement}): Please clarify whether ${g.description}`);
        });
      } else {
        sections.push(
          '1. [ACTION REQUIRED: Review RFP evaluation criteria and insert specific technical/commercial queries prior to pre-bid deadline]'
        );
      }
    } else if (packType === 'pack3_technical') {
      sections.push('\n## 1. Executive Summary & Firm Background');
      const boiler = verifiedCards.find(c => c.card_type === 'boilerplate_block');
      sections.push(
        boiler?.fields?.summary || `${leadLabel} submits this technical proposal in response to ${tender.title}.`
      );

      sections.push('\n## 2. Technical Approach & Methodology');
      const meth = verifiedCards.find(c => c.card_type === 'methodology_block');
      sections.push(
        meth?.fields?.summary || ragExcerpts || '[ACTION REQUIRED: Elaborate project-specific technical methodology]'
      );

      sections.push('\n## 3. Relevant Past Experience');
      const creds = verifiedCards.filter(c => c.card_type === 'project_credential');
      if (creds.length === 0) {
        sections.push(
          '[ACTION REQUIRED: Verify project_credential cards in Firm Vault to populate experience section]'
        );
      } else {
        for (const c of creds) {
          sections.push(`- ${c.title}: ${c.fields?.summary || 'Verified project credential'}`);
        }
      }

      sections.push('\n## 4. Proposed Team Composition');
      const cvs = verifiedCards.filter(c => c.card_type === 'personnel_cv');
      if (cvs.length === 0) {
        sections.push('[ACTION REQUIRED: Verify personnel_cv cards in Firm Vault to populate key experts]');
      } else {
        for (const c of cvs) {
          sections.push(`- ${c.title}: ${c.fields?.summary || 'Verified CV'}`);
        }
      }
    } else if (packType === 'pack4_declarations') {
      sections.push('\n## Bid Submission Letter & Prescribed Undertakings');
      sections.push(`To: ${tender.organization}`);
      sections.push(
        `Subject: Submission of Bid for ${tender.title} (Ref: ${tender.reference_no || '[ACTION REQUIRED: Verify Ref]'})`
      );
      sections.push(
        `\nWe, ${leadLabel}, hereby submit our proposal in accordance with the bidding documents. All statements and credentials herein are true and verified.`
      );
      if (lead?.authorized_signatory_name?.trim()) {
        sections.push(
          `\nAuthorized Signatory: ${lead.authorized_signatory_name.trim()}${
            lead.authorized_signatory_designation?.trim() ? ` (${lead.authorized_signatory_designation.trim()})` : ''
          }`
        );
      } else {
        sections.push(
          '\n[ACTION REQUIRED: Authorized Signatory Name, Designation, Signature & Company Stamp before submission]'
        );
      }
    } else if (packType === 'custom_document' && outline) {
      for (const sec of outline) {
        sections.push(`\n## ${sec.heading}`);
        sections.push(sec.notes || '[ACTION REQUIRED: Complete section details]');
      }
    }

    return sections.join('\n');
  };

  const allowGeminiPrivate = getAppSetting('allow_gemini_firm_private') === 'true';
  const hasDeepSeek = Boolean(getDeepSeekApiKey());
  const hasGemini = Boolean(getGeminiApiKey()) && allowGeminiPrivate;
  if ((hasDeepSeek || hasGemini) && hasTextAiEngine() && tryConsumeDailyAiText()) {
    const sanitizeCompanyForAi = (company: CompanyProfile | null | undefined) => {
      if (!company) return null;
      const {
        logo_path: _logo,
        letterhead_path: _letterhead,
        ...rest
      } = company as CompanyProfile & {
        logo_path?: string | null;
        letterhead_path?: string | null;
      };
      return rest;
    };
    const prompt = `You are drafting ${PACK_TITLES[packType]} in English for a Pakistani procurement bid.
STRICT FACT-LOCK RULE: Use ONLY verified facts from the Firm Vault data below. Never invent contract values, dates, personnel names, or registrations. If a required fact is missing, insert "[ACTION REQUIRED: <what is needed>]".

Opportunity: ${tender.title} (${tender.reference_no || 'N/A'})
Agency: ${tender.organization}
Lead Bidder: ${JSON.stringify(sanitizeCompanyForAi(lead))}
JV Partners: ${JSON.stringify(jvPartners.map(sanitizeCompanyForAi))}
Verified Knowledge Cards: ${JSON.stringify(verifiedCards.slice(0, 20))}
Included RFP Prescribed Forms: ${JSON.stringify(relevantForms)}
${outline ? `Approved Outline: ${JSON.stringify(outline)}` : ''}
Reference Excerpts:
${ragExcerpts.slice(0, 4000)}

Write clean Markdown with #, ##, ### headings and bullet points.`;

    if (getDeepSeekApiKey()) {
      const out = await callTextAiCompletion({
        systemPrompt: 'Write concise, formal procurement proposal prose in English following strict Fact-Lock rules.',
        userPrompt: prompt,
        temperature: 0.2,
        privacyClass: 'firm_private'
      });
      if (out) return out;
    }

    const geminiKey = getGeminiApiKey();
    if (geminiKey && getAppSetting('allow_gemini_firm_private') === 'true') {
      try {
        const ai = getAiClient(geminiKey);
        const out = await generateWithFallback(ai, {
          contents: [{ role: 'user', parts: [{ text: prompt }] }]
        });
        if (out) return out;
      } catch {
        // Fallback to deterministic build
      }
    }
  }

  return deterministicBuild();
}

export async function generateProposalPack(params: {
  tenderId: string;
  packType: ProposalPackType;
  customTitle?: string;
}): Promise<ProposalDraft | null> {
  const tender = getTenderById(params.tenderId);
  if (!tender) return null;

  const { lead, jvPartners, allMembers, verifiedCards } = resolveTeamContext(params.tenderId);
  const forms = listRfpForms(params.tenderId);
  const dir = ensureTenderProposalDir(params.tenderId);
  const version = getNextDraftVersion(params.tenderId, params.packType);
  const title = params.customTitle?.trim() || PACK_TITLES[params.packType];

  if (params.packType === 'financial_framework') {
    const xlsxPath = path.join(dir, `v${version}-${params.packType}.xlsx`);
    const hash = await writeFinancialFrameworkXlsx({
      destPath: xlsxPath,
      tender,
      lead,
      allMembers
    });
    return createProposalDraft({
      tender_id: params.tenderId,
      pack_type: params.packType,
      title,
      version,
      content_markdown: 'A4 Financial Framework generated with blank rate/figure cells for operator entry.',
      xlsx_path: xlsxPath,
      sha256: hash
    });
  }

  const companyIds = allMembers.map(m => m.company.id);
  const ragHits = await retrieveTopChunks(`${tender.title} ${tender.description || ''}`, {
    ...(companyIds.length > 0 ? { companyIds } : {}),
    topK: 4
  });
  const ragExcerpts = ragHits.map(h => `[${h.itemTitle}]: ${h.content.slice(0, 600)}`).join('\n\n');

  const markdown = await draftMarkdownWithAiOrFallback({
    tender,
    packType: params.packType,
    lead,
    jvPartners,
    verifiedCards,
    forms,
    ragExcerpts
  });

  const docxPath = path.join(dir, `v${version}-${params.packType}.docx`);
  const membersMap = new Map(allMembers.map(m => [m.company.id, m]));
  const hash = await writeWordDocument({
    destPath: docxPath,
    tender,
    title,
    lead,
    markdown,
    credentialsTableCards:
      params.packType === 'pack3_technical' || params.packType === 'pack1_gonogo' ? verifiedCards : undefined,
    membersByCompany: membersMap
  });

  // Preserve any existing -WORKING.docx path from prior versions without overwriting it
  const workingPathCandidate = path.join(dir, `${params.packType}-WORKING.docx`);
  const existingWorkingPath = fs.existsSync(workingPathCandidate) ? workingPathCandidate : null;

  return createProposalDraft({
    tender_id: params.tenderId,
    pack_type: params.packType,
    title,
    version,
    content_markdown: markdown,
    docx_path: docxPath,
    working_docx_path: existingWorkingPath,
    sha256: hash
  });
}

/**
 * Hand-off to Word: creates `<packType>-WORKING.docx` ONLY if it does not already exist on disk.
 * Never overwrites an operator's manual Word edits.
 */
export function ensureWorkingCopy(draftId: string): { draft: ProposalDraft; created: boolean } | null {
  const draft = getProposalDraftById(draftId);
  if (!draft || draft.status === 'submitted' || !draft.docx_path || !fs.existsSync(draft.docx_path)) return null;

  const dir = ensureTenderProposalDir(draft.tender_id);
  const workingFilename =
    draft.pack_type === 'custom_document' ? `custom-${draft.id}-WORKING.docx` : `${draft.pack_type}-WORKING.docx`;
  const workingPath = path.join(dir, workingFilename);
  let created = false;
  try {
    fs.copyFileSync(draft.docx_path, workingPath, fs.constants.COPYFILE_EXCL);
    created = true;
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    if (err?.code !== 'EEXIST') throw err;
  }
  const updated = updateProposalDraft(draftId, { working_docx_path: workingPath }) || draft;
  return { draft: updated, created };
}

/**
 * Outline-First Custom Document Builder: step 1 creates an unapproved outline (no .docx yet).
 */
export function createCustomOutlineDraft(params: {
  tenderId: string;
  title: string;
  topic: string;
}): ProposalDraft | null {
  const tender = getTenderById(params.tenderId);
  if (!tender) return null;

  const version = getNextDraftVersion(params.tenderId, 'custom_document');
  const outline: ProposalOutlineSection[] = [
    { heading: '1. Purpose & Context', notes: `Response to ${tender.title} (${params.topic})` },
    {
      heading: '2. Technical / Operational Details',
      notes: `Address ${params.topic} using verified Firm Vault records`
    },
    { heading: '3. Compliance & Sign-Off', notes: 'Authorized signatory confirmation' }
  ];

  return createProposalDraft({
    tender_id: params.tenderId,
    pack_type: 'custom_document',
    title: params.title.trim() || `Custom: ${params.topic}`,
    version,
    content_markdown: '',
    outline_json: outline,
    outline_approved: 0
  });
}

/**
 * Outline-First Custom Document Builder: step 2 approves outline and builds the .docx on letterhead.
 */
export async function approveAndBuildCustomDocument(
  draftId: string,
  outline?: ProposalOutlineSection[]
): Promise<ProposalDraft | null> {
  const draft = getProposalDraftById(draftId);
  if (!draft || draft.pack_type !== 'custom_document' || draft.status === 'submitted') return null;
  const tender = getTenderById(draft.tender_id);
  if (!tender) return null;

  const finalOutline = outline && outline.length > 0 ? outline : draft.outline_json || [];
  if (finalOutline.length === 0) return null;

  const { lead, jvPartners, verifiedCards } = resolveTeamContext(draft.tender_id);
  const forms = listRfpForms(draft.tender_id);

  const markdown = await draftMarkdownWithAiOrFallback({
    tender,
    packType: 'custom_document',
    lead,
    jvPartners,
    verifiedCards,
    forms,
    ragExcerpts: '',
    outline: finalOutline
  });

  const dir = ensureTenderProposalDir(draft.tender_id);
  const docxPath = path.join(dir, `v${draft.version}-custom-${draft.id}.docx`);
  const hash = await writeWordDocument({
    destPath: docxPath,
    tender,
    title: draft.title,
    lead,
    markdown
  });

  return updateProposalDraft(draft.id, {
    outline_json: finalOutline,
    outline_approved: 1,
    status: 'approved',
    is_stale: 0,
    stale_reason: null,
    content_markdown: markdown,
    docx_path: docxPath,
    sha256: hash
  });
}

/**
 * Freezes a SHA-256 snapshot of all latest generated/working proposal files when submitted.
 */
export function freezeSubmittedSnapshot(tenderId: string): ProposalSnapshot | null {
  const tender = getTenderById(tenderId);
  if (!tender) return null;

  // listProposalDrafts returns ordered by (pack_type ASC, version DESC, created_at DESC)
  const drafts = listProposalDrafts(tenderId);
  const activeDrafts: ProposalDraft[] = [];
  const seenKeys = new Set<string>();

  for (const d of drafts) {
    if (d.status === 'submitted') continue;
    if (d.pack_type === 'custom_document' && (!d.outline_approved || d.status !== 'approved')) continue;
    const key = d.pack_type === 'custom_document' ? `custom:${d.id}` : d.pack_type;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    activeDrafts.push(d);
  }

  const files: ProposalSnapshot['files'] = [];
  const seenPaths = new Set<string>();

  for (const d of activeDrafts) {
    // Prefer the human-edited -WORKING.docx copy over the generated .docx; also include .xlsx when present
    const wordCandidate =
      d.working_docx_path && fs.existsSync(d.working_docx_path)
        ? d.working_docx_path
        : d.docx_path && fs.existsSync(d.docx_path)
          ? d.docx_path
          : null;
    const candidates = [wordCandidate, d.xlsx_path && fs.existsSync(d.xlsx_path) ? d.xlsx_path : null].filter(
      (p): p is string => Boolean(p)
    );
    for (const p of candidates) {
      if (seenPaths.has(p)) continue;
      seenPaths.add(p);
      files.push({
        pack_type: d.pack_type,
        title: d.title,
        filename: path.basename(p),
        path: p,
        sha256: sha256File(p)
      });
    }
  }

  if (files.length === 0) return null;
  return createProposalSnapshot(tenderId, files);
}

export interface SectionRedraftResult {
  sectionHeading: string;
  markdown: string;
  citations: string[];
  mode: 'ai' | 'deterministic';
  snippetFilename: string;
  snippetPath: string;
}

/**
 * Redrafts a single proposal section as a paste-in Markdown + standalone `.docx` snippet
 * grounded in verified Firm Vault cards and RAG chunks. Never modifies `-WORKING.docx`.
 */
export async function redraftProposalSection(params: {
  tenderId: string;
  sectionHeading: string;
  instructions: string;
  currentText?: string;
}): Promise<SectionRedraftResult | null> {
  const tender = getTenderById(params.tenderId);
  if (!tender) return null;

  const heading = params.sectionHeading.trim();
  const instructions = params.instructions.trim();
  const { lead, jvPartners, allMembers, verifiedCards } = resolveTeamContext(params.tenderId);
  const companyIds = allMembers.map(m => m.company.id);

  const ragHits = await retrieveTopChunks(`${heading} ${instructions} ${tender.title}`, {
    ...(companyIds.length > 0 ? { companyIds } : {}),
    topK: 4
  });
  const ragExcerpts = ragHits.map(h => `[${h.itemTitle}]: ${h.content.slice(0, 600)}`).join('\n\n');
  const citations = [
    ...verifiedCards.slice(0, 6).map(c => `Card: ${c.title} (${c.card_type})`),
    ...ragHits.map(h => `Doc: ${h.itemTitle}`)
  ];

  const deterministicSnippet = (): string => {
    const lines: string[] = [`## ${heading}`, ''];
    lines.push(
      `Prepared for **${tender.organization}** — *${tender.title}*${tender.reference_no ? ` (Ref: ${tender.reference_no})` : ''}.`
    );
    lines.push('');
    lines.push(`**Redraft Focus:** ${instructions}`);
    lines.push('');
    if (lead) {
      lines.push(
        `**Lead Bidder:** ${lead.legal_name}${jvPartners.length > 0 ? ` (with JV Partners: ${jvPartners.map(j => j.short_name).join(', ')})` : ''}`
      );
      lines.push('');
    }
    const relevantCards = verifiedCards.slice(0, 5);
    if (relevantCards.length > 0) {
      lines.push('### Verified Firm Evidence');
      for (const c of relevantCards) {
        const summary = typeof c.fields?.summary === 'string' && c.fields.summary ? ` — ${c.fields.summary}` : '';
        lines.push(`- **${c.title}** (${c.card_type})${summary}`);
      }
      lines.push('');
    } else {
      lines.push(
        '[ACTION REQUIRED: Add and verify relevant Firm Vault Knowledge Cards to ground this section with verified credentials.]'
      );
      lines.push('');
    }
    if (ragHits.length > 0) {
      lines.push('### Past Proposal Reference');
      lines.push(ragHits[0].content.slice(0, 500));
      lines.push('');
    }
    if (params.currentText?.trim()) {
      lines.push('### Operator Draft Context');
      lines.push(params.currentText.trim().slice(0, 800));
    }
    return lines.join('\n');
  };

  let markdown: string | null = null;
  let mode: 'ai' | 'deterministic' = 'deterministic';

  const systemPrompt =
    'You are a Pakistani public-procurement proposal specialist. Redraft ONE standalone proposal section in formal English Markdown. ' +
    'Follow the Fact-Lock rule strictly: cite only facts present in Verified Knowledge Cards or RAG excerpts; insert [ACTION REQUIRED: ...] for missing facts.';
  const userPrompt = [
    `Tender: ${tender.title} | Agency: ${tender.organization} | Ref: ${tender.reference_no || 'N/A'}`,
    `Section Heading: ${heading}`,
    `Operator Instructions: ${instructions}`,
    params.currentText?.trim() ? `Existing Section Text:\n${params.currentText.trim().slice(0, 2000)}` : '',
    `Lead Bidder: ${lead ? lead.legal_name : 'Not assigned'}`,
    `Verified Cards:\n${
      verifiedCards
        .slice(0, 8)
        .map(c => `- [${c.card_type}] ${c.title}: ${JSON.stringify(c.fields)}`)
        .join('\n') || 'None'
    }`,
    ragExcerpts ? `RAG Excerpts:\n${ragExcerpts}` : ''
  ]
    .filter(Boolean)
    .join('\n\n');

  if (getDeepSeekApiKey() && tryConsumeDailyAiText()) {
    const out = await callTextAiCompletion({
      systemPrompt,
      userPrompt,
      temperature: 0.25,
      maxTokens: 1600,
      privacyClass: 'firm_private'
    });
    if (out && out.trim().length > 40) {
      markdown = out.trim();
      mode = 'ai';
    }
  } else {
    const geminiKey = getGeminiApiKey();
    if (getAppSetting('allow_gemini_firm_private') === 'true' && geminiKey && tryConsumeDailyAiText()) {
      const client = getAiClient(geminiKey);
      try {
        const out = await generateWithFallback(client, {
          contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }]
        });
        if (out && out.trim().length > 40) {
          markdown = out.trim();
          mode = 'ai';
        }
      } catch {
        // Fallback to deterministic snippet below
      }
    }
  }

  if (!markdown) {
    markdown = deterministicSnippet();
  }

  const slug =
    heading
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'section';
  const snippetFilename = `snippet-${slug}-${Date.now()}.docx`;
  const dir = ensureTenderProposalDir(params.tenderId);
  const snippetPath = path.join(dir, snippetFilename);

  await writeWordDocument({
    destPath: snippetPath,
    tender,
    title: `${heading} (Redrafted Snippet)`,
    lead,
    markdown
  });

  return {
    sectionHeading: heading,
    markdown,
    citations,
    mode,
    snippetFilename,
    snippetPath
  };
}
