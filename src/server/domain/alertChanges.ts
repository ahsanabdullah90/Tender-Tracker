/**
 * Pure helpers for Alerts (docs/10 "Alerts"): building the proposed deadline change of an alert and
 * reading the "deadline_moved_earlier: A → B" review reason. No database access.
 */
import type { AlertFieldChange } from '../../shared/alerts.js';
import { getPktDateKey } from '../../shared/pktDate.js';
import { normalizeExtractedDate } from './dateParser.js';

export const DEADLINE_LABEL = 'Submission deadline';

/** Splits "deadline_moved_earlier: 20 Dec 2026, 11:00 AM PKT → 15 Dec 2026, 11:00 AM PKT". */
export function parseEarlierDeadlineReason(
  reason: string | null | undefined
): { oldFormatted: string; newFormatted: string } | null {
  if (!reason || !reason.startsWith('deadline_moved_earlier:')) return null;
  const body = reason.slice('deadline_moved_earlier:'.length);
  const parts = body.split(/\s*(?:→|->)\s*/);
  if (parts.length !== 2) return null;
  const oldFormatted = parts[0].trim();
  const newFormatted = parts[1].trim();
  return oldFormatted && newFormatted ? { oldFormatted, newFormatted } : null;
}

/** The proposed `closing_date` change of a deadline alert; ISO dates are read from the text when not given. */
export function buildDeadlineChange(
  oldFormatted: string | null,
  newFormatted: string,
  oldIso?: string | null,
  newIso?: string | null
): AlertFieldChange {
  return {
    field: 'closing_date',
    label: DEADLINE_LABEL,
    old_value: oldFormatted,
    new_value: newFormatted,
    old_iso: oldIso ?? normalizeExtractedDate(oldFormatted),
    new_iso: newIso ?? normalizeExtractedDate(newFormatted)
  };
}

/** True when two deadlines fall on the same Pakistan calendar day (listing times are often defaults). */
export function sameDeadlineDay(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const aMs = new Date(a).getTime();
  const bMs = new Date(b).getTime();
  if (isNaN(aMs) || isNaN(bMs)) return false;
  return getPktDateKey(aMs) === getPktDateKey(bMs);
}
