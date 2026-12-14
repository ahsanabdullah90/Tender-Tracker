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

/** Optional context the Inbox sends with a status change so the decision log can learn from it. */
export interface TriageContext {
  source?: TriageSource;
  /** Client-side priority score (0-100) when the decision was made. */
  priority_score?: number | null;
  /** True when the tender had been shown in the Top picks strip. */
  was_top_pick?: boolean;
  /** Optional operator note / preset reason when moving a tender to Passed. */
  pass_reason?: string | null;
}
