/**
 * Client list (EX-4a): pure rules. A client is a procuring agency the operator has tracked a tender for.
 * Each client should have at least one confirmed source (a portal, the client's own site) or be marked
 * "newspaper only"; a client with a source that goes quiet is shown in the Clients panel.
 */

/**
 * Agency name key (Upgrade 5.2): case, punctuation, `&`/`and`, a leading "The" and parenthesised
 * acronyms are ignored, so "The Higher Education Commission (HEC)" and "Higher Education Commission"
 * are one client. Shared with the agency bid history.
 */
export function normalizeAgencyName(name: string | null | undefined): string {
  return (name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

export type ClientCoverage = 'covered' | 'suggested' | 'missing';

export const DEFAULT_CLIENT_QUIET_DAYS = 60;
export const MIN_CLIENT_QUIET_DAYS = 7;
export const MAX_CLIENT_QUIET_DAYS = 365;

export function clampQuietDays(value: number | string | null | undefined): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_CLIENT_QUIET_DAYS;
  return Math.min(MAX_CLIENT_QUIET_DAYS, Math.max(MIN_CLIENT_QUIET_DAYS, n));
}

/**
 * Covered = marked newspaper only, or at least one source the operator confirmed. Suggested = only
 * sources pre-filled from where the client's tenders were found. Missing = nothing yet.
 */
export function clientCoverage(b: {
  newspaperOnly: boolean;
  confirmedSources: number;
  suggestedSources: number;
}): ClientCoverage {
  if (b.newspaperOnly || b.confirmedSources > 0) return 'covered';
  return b.suggestedSources > 0 ? 'suggested' : 'missing';
}

/**
 * Quiet = a client with a confirmed source (not "newspaper only", which has nothing to watch) whose last
 * listing is older than `quietDays`. With no listing at all, the days count from when the operator confirmed
 * or last edited its sources.
 */
export function isClientQuiet(
  b: { newspaperOnly: boolean; confirmedSources: number; lastSeenAt: string | null; confirmedAt?: string | null },
  quietDays: number,
  nowMs: number
): boolean {
  const since = b.lastSeenAt ?? b.confirmedAt;
  if (b.newspaperOnly || b.confirmedSources === 0 || !since) return false;
  const seen = Date.parse(since.includes('T') ? since : `${since.replace(' ', 'T')}Z`);
  return Number.isFinite(seen) && nowMs - seen > quietDays * 86_400_000;
}

/** A source key stored with a client: `portal` rows carry a portal id, `own_site` rows a clean http(s) URL. */
export type ClientSourceKind = 'portal' | 'own_site';
