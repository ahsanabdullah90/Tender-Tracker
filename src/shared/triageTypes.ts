import type { BidOutcomeDetails } from './bidOutcome.js';

/** Where an Inbox Track/Pass decision was made, recorded in the triage decision log (`triage_decisions`). */
export const TRIAGE_SOURCES = ['inbox', 'dashboard', 'top_picks', 'bulk'] as const;
export type TriageSource = (typeof TRIAGE_SOURCES)[number];

/** Quick-pick reasons offered when passing a tender (optional). */
export const PASS_REASON_PRESETS = [
  'Out of scope',
  'Not eligible / gap',
  'Deadline too tight',
  'Value too low',
  'No JV partner',
  'Duplicate / closed'
] as const;

/** Picked for the operator when a corrigendum cancelled the tender. */
export const CLIENT_CANCELLED_REASON = 'Cancelled by client';

/** One-tap reasons asked when a tracked tender is dropped before a bid is sent (EX-1b). */
export const DROP_REASON_PRESETS = [
  'Not our field',
  'Cannot meet eligibility',
  'No partner',
  'Too little time',
  'Price or value',
  CLIENT_CANCELLED_REASON,
  'Other'
] as const;

/** Pass reasons that reflect timing, capacity or listing state rather than scope/sector fit. */
const OPERATIONAL_PASS_REASONS = ['Deadline too tight', 'No JV partner', 'Duplicate / closed'] as const;

/** Pass reasons that reflect scope, eligibility or value fit. */
const SCOPE_PASS_REASONS = ['Out of scope', 'Not eligible / gap', 'Value too low'] as const;

const PASS_REASON_MAX_CHARS = 240;

/** Collapses whitespace/newlines, trims, and caps at 240 chars; returns null when blank. */
export function sanitizePassReason(reason: string | null | undefined): string | null {
  if (typeof reason !== 'string') return null;
  const cleaned = reason.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, PASS_REASON_MAX_CHARS) : null;
}

/**
 * True when a pass reason reflects an operational constraint (tight deadline, no JV partner,
 * duplicate/closed) rather than poor scope/eligibility fit. Mixed reasons that also include a
 * scope/eligibility preset return false so real fit signals are not masked.
 */
export function isOperationalPassReason(reason: string | null | undefined): boolean {
  const clean = sanitizePassReason(reason);
  if (!clean) return false;
  const lower = clean.toLowerCase();
  const segments = lower
    .split(/\s*[—–]\s*/)
    .map(s => s.trim())
    .filter(Boolean);
  const hasScopePreset = segments.some(seg => SCOPE_PASS_REASONS.some(preset => seg === preset.toLowerCase()));
  if (hasScopePreset) return false;
  return OPERATIONAL_PASS_REASONS.some(preset => lower.startsWith(preset.toLowerCase()));
}

/** Optional context the Inbox sends with a status change so the decision log can learn from it. */
export interface TriageContext {
  source?: TriageSource;
  /** Client-side priority score (0-100) when the decision was made. */
  priority_score?: number | null;
  /** True when the tender had been shown in the Top picks strip. */
  was_top_pick?: boolean;
  /** Optional operator note / preset reason when moving a tender to Passed. */
  pass_reason?: string | null;
  /** Recorded with a move to Won, Lost or Cancelled: the scores and who won. */
  outcome_details?: BidOutcomeDetails;
}
