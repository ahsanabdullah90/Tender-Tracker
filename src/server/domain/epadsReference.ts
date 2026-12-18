/**
 * Federal EPADS reference numbers. The same tender carries its EPADS number on epads.gov.pk
 * ("P244386" or "FP208530") and, for tenders copied across, in the Tender Inquiry No field on
 * epms.ppra.gov.pk. Both are stored as `FED-P<digits>` so the deduplicator's reference tier merges
 * them (the "FED" prefix keeps them apart from Sindh/KP EPADS numbers, which are separate sequences).
 * Pure functions with no imports.
 */

const EPADS_REF_RE = /^F?P(\d{5,7})$/i;

/** `FED-P244386` for "P244386" / "FP244386" / "fp244386"; null for anything else. */
export function toEpadsFederalReference(raw?: string | null): string | null {
  const m = String(raw ?? '')
    .trim()
    .match(EPADS_REF_RE);
  return m ? `FED-P${m[1]}` : null;
}

/** The public procurement id in an EPADS URL (`/opportunities/federal/procurements/191568`). */
export function epadsFederalIdFromUrl(url?: string | null): string | null {
  const m = String(url ?? '').match(/epads\.gov\.pk\/opportunities\/federal\/procurements\/(\d+)/i);
  return m ? m[1] : null;
}
