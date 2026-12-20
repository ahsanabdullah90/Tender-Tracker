import { asJsonRow, parseJsonArrayField, type BppraJsonRow } from './bppraReportParsers.js';

/**
 * The whole BPPRA report (NIT, RFP or PQN/EOI) as readable text, so the saved "Portal notice" keeps
 * every field and every item row, not only the short digest used for search. Values are untrusted JSON:
 * HTML in a value is reduced to plain text, and very long values and the whole report are capped.
 */

/** Longest single value kept (characters); a value this long is cut with a visible marker. */
const MAX_VALUE_CHARS = 20_000;
/** Longest whole report kept (characters); the API response itself is capped at 2 MB upstream. */
const MAX_REPORT_CHARS = 1_000_000;

/** `BidSecurityPercentage` -> `Bid Security Percentage`, `Tender_Doc_Fee` -> `Tender Doc Fee`. */
function humanizeKey(key: string): string {
  return key
    .replace(/_+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function plainValue(val: unknown): string {
  let text = '';
  if (typeof val === 'string') {
    text = val
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .trim();
  } else if (typeof val === 'number' && Number.isFinite(val)) {
    text = String(val);
  } else if (typeof val === 'boolean') {
    text = val ? 'Yes' : 'No';
  }
  if (text.length > MAX_VALUE_CHARS) text = `${text.slice(0, MAX_VALUE_CHARS)} [cut]`;
  return text;
}

function rowParts(row: BppraJsonRow): string[] {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(row)) {
    const text = plainValue(val);
    if (text) parts.push(`${humanizeKey(key)}: ${text}`);
  }
  return parts;
}

/** A string that holds a JSON object (the API sometimes wraps a section as text) is read as that object. */
function asObjectField(val: unknown): BppraJsonRow | null {
  if (typeof val === 'string' && val.trim().startsWith('{')) {
    try {
      return asJsonRow(JSON.parse(val));
    } catch {
      return null;
    }
  }
  return asJsonRow(val);
}

export function buildBppraFullReportText(payload: unknown): string {
  const raw = asJsonRow(payload);
  if (!raw) return '';
  const header: string[] = [];
  const sections: string[] = [];

  for (const [key, val] of Object.entries(raw)) {
    const rows = parseJsonArrayField(val).filter(r => r && typeof r === 'object');
    if (rows.length > 0) {
      const lines = rows.map((row, i) => `${i + 1}. ${rowParts(row).join(' | ')}`).filter(l => !/^\d+\. $/.test(l));
      if (lines.length > 0) sections.push(`## ${humanizeKey(key)} (${lines.length})\n${lines.join('\n')}`);
      continue;
    }
    const obj = asObjectField(val);
    if (obj) {
      const parts = rowParts(obj);
      if (parts.length > 0) sections.push(`## ${humanizeKey(key)}\n${parts.join('\n')}`);
      continue;
    }
    const text = plainValue(val);
    if (text) header.push(`${humanizeKey(key)}: ${text}`);
  }

  const report = [...header, ...sections].join('\n\n').trim();
  return report.length > MAX_REPORT_CHARS ? `${report.slice(0, MAX_REPORT_CHARS)}\n[report cut]` : report;
}
