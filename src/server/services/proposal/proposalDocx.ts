import fs from 'fs';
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
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from 'docx';
import type { CompanyProfile, KnowledgeCard, Tender } from '../../../shared/types.js';
import { writeBufferAtomically } from './proposalShared.js';
import { ACTION_REQUIRED_RX, type PrescribedFormTable } from './proposalFormTables.js';

/**
 * Word (.docx) rendering for Proposal Studio: letterhead header, footer, Markdown-to-docx
 * blocks, credentials table and the final document writer.
 */

export function buildLetterheadHeader(lead: CompanyProfile | null): Header {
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

export function buildFooter(tender: Tender): Footer {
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

export function parseInlineTextRuns(text: string, baseColor: string = '111827', forceBold: boolean = false): TextRun[] {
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

export function isMarkdownTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.slice(1, -1).includes('|');
}

export function isMarkdownSeparatorRow(line: string): boolean {
  return /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(line.trim());
}

export function markdownToDocxBlocks(markdown: string): Array<Paragraph | Table> {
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

export function buildCredentialsTable(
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

/** Renders one auto-filled prescribed form table; `[ACTION REQUIRED: ...]` cells are shaded yellow in bold amber. */
export function buildPrescribedFormTable(table: PrescribedFormTable): Table {
  const headerRow = new TableRow({
    tableHeader: true,
    children: table.columns.map(
      label =>
        new TableCell({
          shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'E5E7EB' },
          children: [new Paragraph({ children: [new TextRun({ text: label, bold: true, size: 19 })] })]
        })
    )
  });
  const rows = table.rows.map(
    cells =>
      new TableRow({
        children: table.columns.map((_, colIdx) => {
          const value = cells[colIdx] ?? '';
          const isAction = ACTION_REQUIRED_RX.test(value);
          return new TableCell({
            ...(isAction ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'FEF08A' } } : {}),
            children: [
              new Paragraph({
                children: [
                  new TextRun({
                    text: value,
                    size: 19,
                    bold: isAction,
                    color: isAction ? 'B45309' : '111827',
                    ...(isAction ? { highlight: 'yellow' } : {})
                  })
                ]
              })
            ]
          });
        })
      })
  );
  return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [headerRow, ...rows] });
}

export async function writeWordDocument(params: {
  destPath: string;
  tender: Tender;
  title: string;
  lead: CompanyProfile | null;
  markdown: string;
  credentialsTableCards?: KnowledgeCard[];
  membersByCompany?: Map<string, { company: CompanyProfile; role: 'lead' | 'jv_partner' }>;
  formTables?: PrescribedFormTable[];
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

  if (params.formTables && params.formTables.length > 0) {
    children.push(
      new Paragraph({ text: '' }),
      new Paragraph({
        text: 'Prescribed RFP Forms (Auto-filled from Verified Firm Vault)',
        heading: HeadingLevel.HEADING_2
      }),
      new Paragraph({
        children: [
          new TextRun({
            text: 'Filled only from verified Firm Vault records. Highlighted cells need operator input before submission.',
            size: 18,
            italics: true,
            color: '555555'
          })
        ]
      })
    );
    for (const table of params.formTables) {
      children.push(
        new Paragraph({ text: '' }),
        new Paragraph({ text: table.formTitle, heading: HeadingLevel.HEADING_3 }),
        buildPrescribedFormTable(table)
      );
    }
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
