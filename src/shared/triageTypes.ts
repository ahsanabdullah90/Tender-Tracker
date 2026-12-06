/** Where an Inbox Track/Pass decision was made, recorded in the triage decision log (`triage_decisions`). */
export const TRIAGE_SOURCES = ['inbox', 'dashboard', 'top_picks', 'bulk'] as const;
export type TriageSource = (typeof TRIAGE_SOURCES)[number];

/** Optional context the Inbox sends with a status change so the decision log can learn from it. */
export interface TriageContext {
  source?: TriageSource;
  /** Client-side priority score (0-100) when the decision was made. */
  priority_score?: number | null;
  /** True when the tender had been shown in the Top picks strip. */
  was_top_pick?: boolean;
}
