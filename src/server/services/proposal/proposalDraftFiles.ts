import fs from 'fs';
import path from 'path';
import * as cheerio from 'cheerio';
import type { ProposalDraft } from '../../../shared/types.js';
import type { ProposalDraftFileKind, ProposalDraftPreview } from '../../../shared/bidControlTypes.js';
import { PROPOSALS_DIR } from '../../db/index.js';
import { readZipArchive } from '../../domain/zipArchive.js';

/** An action on a draft that cannot go ahead; `status` is the HTTP code the route answers with. */
export class ProposalDraftActionError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
    this.name = 'ProposalDraftActionError';
  }
}

/** True when `target` is a path inside `data/proposals/` (not the folder itself). */
export function isInsideProposalsDir(target: string): boolean {
  const rel = path.relative(path.resolve(PROPOSALS_DIR), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** The stored path for one kind of file of a draft, or null when the draft has none. */
export function draftPathFor(draft: ProposalDraft, kind: ProposalDraftFileKind): string | null {
  return (kind === 'working' ? draft.working_docx_path : kind === 'xlsx' ? draft.xlsx_path : draft.docx_path) || null;
}

/**
 * The file an action works on, chosen by the server from the draft id (G-8: a request never names a path).
 * Without a kind it prefers the -WORKING.docx, then the .docx, then the .xlsx.
 */
export function resolveDraftFile(
  draft: ProposalDraft,
  kind?: ProposalDraftFileKind
): { kind: ProposalDraftFileKind; filePath: string } {
  const order: ProposalDraftFileKind[] = kind ? [kind] : ['working', 'docx', 'xlsx'];
  for (const k of order) {
    const stored = draftPathFor(draft, k);
    if (!stored) continue;
    const filePath = path.resolve(stored);
    if (!isInsideProposalsDir(filePath)) throw new ProposalDraftActionError('Invalid proposal file path', 400);
    try {
      if (fs.statSync(filePath).isFile()) return { kind: k, filePath };
    } catch {
      /* the file is gone: try the next kind, or report it below */
    }
  }
  throw new ProposalDraftActionError('Generated file not found on disk', 404);
}

const PREVIEW_MAX_CHARS = 400_000;
const SHEET_MAX_ROWS = 200;
const SHEET_MAX_COLS = 30;
const SHEET_MAX_SHEETS = 6;

const SAFE_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'strong',
  'em',
  'br'
]);

interface MinNode {
  type: string;
  data?: string;
  name?: string;
  children?: MinNode[];
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Rebuilds converted Word HTML from a short list of tags with no attributes, so nothing in a file can run in the page. */
export function sanitizePreviewHtml(html: string): string {
  const $ = cheerio.load(html);
  const walk = (nodes: MinNode[]): string =>
    nodes
      .map(node => {
        if (node.type === 'text') return escapeHtml(node.data ?? '');
        if (node.type !== 'tag') return '';
        const name = (node.name ?? '').toLowerCase();
        if (name === 'script' || name === 'style') return '';
        if (name === 'br') return '<br>';
        const inner = walk(node.children ?? []);
        return SAFE_TAGS.has(name) ? `<${name}>${inner}</${name}>` : inner;
      })
      .join('');
  return walk($('body').contents().toArray() as unknown as MinNode[]);
}

async function previewDocx(filePath: string): Promise<{ html: string; truncated: boolean }> {
  const mammoth = (await import('mammoth')) as unknown as {
    convertToHtml: (input: { path: string }) => Promise<{ value?: string }>;
  };
  const converted = await mammoth.convertToHtml({ path: filePath });
  const html = sanitizePreviewHtml(converted.value ?? '');
  return html.length > PREVIEW_MAX_CHARS
    ? { html: html.slice(0, PREVIEW_MAX_CHARS), truncated: true }
    : { html, truncated: false };
}

const unescapeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/[^A-Za-z]/g, '').toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return Math.max(0, n - 1);
}

/** Reads the sheets of a workbook written by Proposal Studio (inline strings, numbers, formulas shown as `=formula`). */
function previewXlsx(filePath: string): { sheets: Array<{ name: string; rows: string[][] }>; truncated: boolean } {
  const entries = readZipArchive(filePath);
  const text = (p: string) => entries.find(e => e.path === p)?.data.toString('utf8') ?? '';
  const names = Array.from(text('xl/workbook.xml').matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)).map(m =>
    unescapeXml(m[1])
  );
  const sheets: Array<{ name: string; rows: string[][] }> = [];
  let truncated = names.length > SHEET_MAX_SHEETS;
  for (let i = 0; i < Math.min(names.length, SHEET_MAX_SHEETS); i++) {
    const rows: string[][] = [];
    const rowMatches = Array.from(text(`xl/worksheets/sheet${i + 1}.xml`).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g));
    if (rowMatches.length > SHEET_MAX_ROWS) truncated = true;
    for (const rowMatch of rowMatches.slice(0, SHEET_MAX_ROWS)) {
      const row: string[] = [];
      for (const cell of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const ref = /\br="([A-Za-z]+\d+)"/.exec(cell[1])?.[1] ?? '';
        const col = columnIndex(ref);
        if (col >= SHEET_MAX_COLS) {
          truncated = true;
          continue;
        }
        const body = cell[2];
        const inline = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(body)?.[1];
        const formula = /<f>([\s\S]*?)<\/f>/.exec(body)?.[1];
        const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        row[col] = unescapeXml(inline ?? (formula !== undefined ? `=${formula}` : (value ?? '')));
      }
      rows.push(Array.from(row, c => c ?? ''));
    }
    sheets.push({ name: names[i], rows });
  }
  return { sheets, truncated };
}

/** In-app preview of a draft file: Word text and tables, or the sheets of a workbook. */
export async function previewDraftFile(
  draft: ProposalDraft,
  kind?: ProposalDraftFileKind
): Promise<ProposalDraftPreview> {
  const { kind: resolvedKind, filePath } = resolveDraftFile(draft, kind);
  const filename = path.basename(filePath);
  try {
    if (resolvedKind === 'xlsx') return { kind: resolvedKind, filename, format: 'xlsx', ...previewXlsx(filePath) };
    return { kind: resolvedKind, filename, format: 'docx', ...(await previewDocx(filePath)) };
  } catch (err) {
    if (err instanceof ProposalDraftActionError) throw err;
    throw new ProposalDraftActionError('This file could not be previewed. Use Open in Word or Excel instead.', 400);
  }
}
