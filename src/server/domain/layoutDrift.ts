/**
 * Portal drift alarm (UP-3): the pure rules. A portal whose page layout changed still returns
 * listings, but fields stop being filled (no closing date, no reference, no document link), so the
 * share of listings that carry each field falls well below that portal's own recent norm.
 */

export const LAYOUT_FIELDS = ['closing_date', 'reference', 'document_link'] as const;
export type LayoutField = (typeof LAYOUT_FIELDS)[number];

/** How many listings of each kind one scan returned. */
export interface ListingCoverage {
  listed: number;
  withDate: number;
  withRef: number;
  withDoc: number;
}

/** The slice of a stored scan the baseline reads. */
export interface CoverageRun extends ListingCoverage {
  outcome: string;
  usedAiFallback: boolean;
}

export interface LayoutDrop {
  field: LayoutField;
  /** Share of listings with the field in the baseline, 0..1. */
  baseline: number;
  /** Share in the scan being checked, 0..1. */
  now: number;
}

export interface LayoutVerdict {
  drifted: boolean;
  drops: LayoutDrop[];
  /** Why no verdict was possible (too few baseline scans or too few listings); null when judged. */
  skipped: 'short_history' | 'few_listings' | null;
}

/** Scans (most recent first) that make up the baseline. */
export const BASELINE_SCANS = 10;
/** Baseline scans needed before the alarm may fire. */
export const MIN_BASELINE_SCANS = 3;
/** Listings a scan (and the baseline as a whole) needs before shares mean anything. */
export const MIN_LISTINGS = 5;
/** A field alarms when its share falls by more than this many points (0.30 = 30 points). */
export const DROP_POINTS = 0.3;
/** A field that was rarely filled to begin with is never judged: it has nothing to lose. */
export const MIN_BASELINE_SHARE = 0.5;

const FIELD_COUNT: Record<LayoutField, keyof ListingCoverage> = {
  closing_date: 'withDate',
  reference: 'withRef',
  document_link: 'withDoc'
};

export const LAYOUT_FIELD_LABELS: Record<LayoutField, string> = {
  closing_date: 'closing date',
  reference: 'reference',
  document_link: 'document link'
};

/** Counts the fields a scan's listings carry. */
export function measureCoverage(
  items: readonly { closingDate?: string | null; referenceNo?: string; attachmentUrls?: string[] }[]
): ListingCoverage {
  const has = (v: string | null | undefined) => typeof v === 'string' && v.trim().length > 0;
  return {
    listed: items.length,
    withDate: items.filter(i => has(i.closingDate)).length,
    withRef: items.filter(i => has(i.referenceNo)).length,
    withDoc: items.filter(i => Array.isArray(i.attachmentUrls) && i.attachmentUrls.some(u => has(u))).length
  };
}

function share(c: ListingCoverage, field: LayoutField): number {
  return c.listed > 0 ? Number(c[FIELD_COUNT[field]]) / c.listed : 0;
}

/**
 * Compares one scan with the portal's baseline: the last `BASELINE_SCANS` clean scans (`ok`, not read
 * by the AI fallback, with enough listings), pooled. Fires when any field that the baseline filled in
 * at least half the time lost more than `DROP_POINTS`. `previous` is newest first.
 */
export function judgeLayout(current: ListingCoverage, previous: readonly CoverageRun[]): LayoutVerdict {
  if (current.listed < MIN_LISTINGS) return { drifted: false, drops: [], skipped: 'few_listings' };
  const clean = previous
    .filter(r => r.outcome === 'ok' && !r.usedAiFallback && r.listed >= MIN_LISTINGS)
    .slice(0, BASELINE_SCANS);
  if (clean.length < MIN_BASELINE_SCANS) return { drifted: false, drops: [], skipped: 'short_history' };
  const pooled: ListingCoverage = { listed: 0, withDate: 0, withRef: 0, withDoc: 0 };
  for (const r of clean) {
    pooled.listed += r.listed;
    pooled.withDate += r.withDate;
    pooled.withRef += r.withRef;
    pooled.withDoc += r.withDoc;
  }
  const drops: LayoutDrop[] = [];
  for (const field of LAYOUT_FIELDS) {
    const baseline = share(pooled, field);
    const now = share(current, field);
    if (baseline >= MIN_BASELINE_SHARE && baseline - now > DROP_POINTS) drops.push({ field, baseline, now });
  }
  return { drifted: drops.length > 0, drops, skipped: null };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** The one line shown next to the "Layout changed?" chip. */
export function describeLayoutDrops(drops: readonly LayoutDrop[]): string {
  return drops.map(d => `${LAYOUT_FIELD_LABELS[d.field]} ${pct(d.baseline)} → ${pct(d.now)}`).join(', ');
}
