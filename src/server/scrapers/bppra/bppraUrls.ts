import { BidBrief } from '../../../shared/types.js';

/** BPPRA (Balochistan) endpoints, URL normalisation and report-link parsing. */

export const BPPRA_PORTAL_ORIGIN = 'https://bpptwo.vdc.services:5451';
export const BPPRA_REPORT_API_BASE = 'https://bpptwo.vdc.services:9446';
export const BPPRA_EXTRA_TABS = ['/RFP', '/PreQualification', '/EOI'] as const;

export interface BppraDetailMeta {
  bidId: number;
  bidBrief: BidBrief;
  extractedText: string;
  /** The whole report as readable text (every field and row); saved as the Portal notice. */
  reportText?: string;
  boqPdfUrl: string | null;
  attachmentUrls?: string[];
  isCorrigendum: boolean;
}

/**
 * Collapses redundant slashes in BPPRA report URLs (e.g. `:9446//Reports/...` -> `:9446/Reports/...`)
 * without disturbing `https://`.
 */
export function normalizeBppraUrl(url: string): string {
  if (!url) return url;
  return url.trim().replace(/^(https?:\/\/[^/]+)(\/{2,})/i, '$1/');
}

export type BppraReportKind = 'nit' | 'rfp' | 'pqn';

export interface BppraReportTarget {
  bidId: number;
  kind: BppraReportKind;
}

/**
 * Extracts and classifies the numeric BPPRA report/bid ID from any `:9446/Reports/...?id=<num>` URL,
 * including malformed query strings like `?id=1164Nitflaf=true`.
 */
export function extractBppraReportTarget(url?: string | null): BppraReportTarget | null {
  if (!url) return null;
  const match = url.match(/bpptwo\.vdc\.services:9446\/+Reports\/([^?#]*)[?&]id=(\d+)/i);
  if (!match) return null;
  const reportPath = match[1] || '';
  const id = Number(match[2]);
  if (!Number.isFinite(id) || id <= 0) return null;

  let kind: BppraReportKind = 'nit';
  if (/CS\/RFPDocument|RFP(?:NIT)?Document/i.test(reportPath)) {
    kind = 'rfp';
  } else if (/PQN\/|PQNDocument|NITDocumentPQN|NITDocumentCSEOI/i.test(reportPath)) {
    kind = 'pqn';
  }
  return { bidId: id, kind };
}

/**
 * Backward-compatible helper returning only the numeric BPPRA report/bid ID.
 */
export function extractBppraBidId(url?: string | null): number | null {
  return extractBppraReportTarget(url)?.bidId ?? null;
}
