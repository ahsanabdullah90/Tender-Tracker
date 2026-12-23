import { checkTenderExclusion, isRepairMaintenanceTitle, parseTenderValuePkr } from './tenderExclusions.js';
import { DEFAULT_PROFILE_RULES, type ProfileRules } from '../../shared/profileAdmin.js';

/** Why a value-filtered listing stays on the Filtered out list (F2-14). */
export type ValueKeepReason =
  'repair_maintenance' | 'expired' | 'no_keyword_match' | 'at_or_under_25m' | 'stored_value_stands';

/** A stored value worded as a deposit (bid security, pay order, earnest money): the D-3 bug read these as the tender value. */
const DEPOSIT_WORDING_RE =
  /bid\s*security|security\s*deposit|performance\s*security|pay\s*order|earnest|deposit|guarantee|bank\s*draft|\bcdr\b|call\s*deposit/i;

const REAL_COST_WORDING_RE = /\bboq\b|bill\s+of\s+quantities|\btotal\b|\bapproved\b|\bestimated\b/i;

export function isDepositWorded(label: string | null | undefined): boolean {
  const text = label || '';
  // A figure called a bill-of-quantities total, an approved or estimated cost is the real value, even if the note mentions a deposit.
  return DEPOSIT_WORDING_RE.test(text) && !REAL_COST_WORDING_RE.test(text);
}

export type ValueRestoreDecision =
  /** `valueLabel` is the value read from the documents, or null when none could be read or none is stated. */
  { action: 'restore'; valueLabel: string | null } | { action: 'keep'; reason: ValueKeepReason; valueLabel?: string };

export interface ValueRestoreInput {
  title: string;
  closingDate: string | null;
  /** Tracks the listing matches today (empty: the keyword rules still keep it out). */
  matchedTracks: string[];
  /** The value stored on the listing when it was filtered. */
  storedValueLabel: string | null;
  /** The value found in its documents by the fixed extractor (`findEstimatedValue`), or null. */
  documentValueLabel: string | null;
  /** The rules of the profile the restore runs for (P-4a); the defaults when not given. */
  rules?: ProfileRules;
}

/**
 * Decides whether a listing filtered for its value (the D-3 bid-security bug) may go back to the Inbox.
 * Ahsan, 16 Dec 2026: hide only a tender whose re-read value is known and at or below PKR 25M; show one above
 * PKR 25M, or one whose value cannot be read or is not stated, as long as every other rule still passes
 * (not repair work, not expired, still matches a keyword group). The old stored value was a deposit figure,
 * so it is never kept: the restored tender carries the re-read value, or none.
 */
export function decideValueRestore(input: ValueRestoreInput, nowMs: number): ValueRestoreDecision {
  const rules = input.rules ?? DEFAULT_PROFILE_RULES;
  if (rules.excludeRepairMaintenance && isRepairMaintenanceTitle(input.title)) {
    return { action: 'keep', reason: 'repair_maintenance' };
  }
  const closingMs = input.closingDate ? new Date(input.closingDate).getTime() : NaN;
  if (Number.isFinite(closingMs) && closingMs < nowMs) return { action: 'keep', reason: 'expired' };
  if (input.matchedTracks.length === 0) return { action: 'keep', reason: 'no_keyword_match' };
  const label = input.documentValueLabel;
  // A stored value that is not worded as a deposit is a real figure (a bill-of-quantities total, an approved cost): it stands.
  if (!label && parseTenderValuePkr(input.storedValueLabel) !== null && !isDepositWorded(input.storedValueLabel)) {
    return { action: 'keep', reason: 'stored_value_stands', valueLabel: input.storedValueLabel ?? undefined };
  }
  if (!label || parseTenderValuePkr(label) === null) return { action: 'restore', valueLabel: null };
  if (checkTenderExclusion({ title: input.title, estimatedValue: label }, rules)) {
    return { action: 'keep', reason: 'at_or_under_25m', valueLabel: label };
  }
  return { action: 'restore', valueLabel: label };
}
