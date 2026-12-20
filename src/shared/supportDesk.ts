/**
 * "Contact the Support Desk" (DR-6): problems with tender documents that the app cannot fix itself, grouped by
 * portal, and the plain-text report the operator can copy or save. Pure, so the server and the screens share it.
 * A report holds portal and tender names, what failed, since when and the last error text; never secrets or files.
 */

export type SupportProblemState = 'failed' | 'portal_blocked' | 'needs_sign_in';

export interface SupportProblemItem {
  tenderId: string;
  reference: string | null;
  title: string;
  state: SupportProblemState;
  /** Last error text, cleaned of secrets and web-address queries. */
  detail: string;
  /** When the tender reached this state (ISO), if known. */
  since: string | null;
}

export interface SupportProblemPortal {
  portalId: string;
  portalName: string;
  total: number;
  /** The first few problems; `total` says how many there are in all. */
  items: SupportProblemItem[];
}

export interface SupportDeskResponse {
  /** The Support Desk contact the operator saved in Settings; empty until set. */
  contact: string;
  problems: SupportProblemPortal[];
}

export const SUPPORT_ITEMS_PER_PORTAL = 10;
export const SUPPORT_CONTACT_MAX = 300;

export const SUPPORT_STATE_TEXT: Record<SupportProblemState, string> = {
  failed: 'The documents could not be downloaded after all retries',
  portal_blocked: 'The portal refused the download',
  needs_sign_in: 'The portal asks for a sign-in the app does not have'
};

/** One line for a bell or tile, e.g. "3 tenders at Sindh PPRA: the documents could not be downloaded". */
export function supportProblemSummary(p: SupportProblemPortal): string {
  const states = [...new Set(p.items.map(i => i.state))];
  const why = states.length === 1 ? SUPPORT_STATE_TEXT[states[0]].toLowerCase() : 'documents could not be downloaded';
  return `${p.total} tender${p.total === 1 ? '' : 's'} at ${p.portalName}: ${why}`;
}

function supportDate(iso: string | null): string {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown' : d.toISOString().slice(0, 10);
}

/** The plain-text problem report for one portal (or, when none is given, every portal with a problem). */
export function supportReportText(
  problems: readonly SupportProblemPortal[],
  contact: string,
  generatedAt: Date,
  portalId?: string
): string {
  const shown = portalId ? problems.filter(p => p.portalId === portalId) : problems;
  const lines = [
    'Tender Tracker problem report',
    `Created: ${generatedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    contact ? `Support Desk: ${contact}` : 'Support Desk: (not set in Settings & data)',
    ''
  ];
  if (shown.length === 0) lines.push('No document problems are open.');
  for (const p of shown) {
    lines.push(`Portal: ${p.portalName} (${p.portalId})`, `Tenders with a problem: ${p.total}`);
    for (const i of p.items) {
      lines.push(
        `- ${i.reference ? `${i.reference}: ` : ''}${i.title}`,
        `  What failed: ${SUPPORT_STATE_TEXT[i.state]}`,
        `  Since: ${supportDate(i.since)}`,
        `  Last error: ${i.detail || 'none recorded'}`
      );
    }
    if (p.total > p.items.length) lines.push(`  ...and ${p.total - p.items.length} more.`);
    lines.push('');
  }
  lines.push('This report holds no passwords, keys or documents.');
  return lines.join('\n');
}
