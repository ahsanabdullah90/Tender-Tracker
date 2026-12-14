/** Pipeline statuses and the small status tests shared by client and server (re-exported by `types.ts`). */
export const TENDER_STATUSES = [
  'New Opportunity',
  'Watching',
  'Under Review',
  'Planned',
  'Preparing Bid',
  'Submitted',
  'Won',
  'Lost',
  'Cancelled',
  'Passed'
] as const;

export type OpportunityStatus = (typeof TENDER_STATUSES)[number];

export function isInboxTenderStatus(status?: string | null): boolean {
  return status === 'New Opportunity' || status === 'Watching';
}
export function isPostSubmissionStatus(status?: string | null): boolean {
  return status === 'Submitted' || isResultStatus(status);
}
/** A recorded result (Won, Lost or Cancelled): only these put a bid's folder in Closed. */
export function isResultStatus(status?: string | null): boolean {
  return status === 'Won' || status === 'Lost' || status === 'Cancelled';
}
/** Tracked but not yet sent: To Be Decided (`Under Review`), `Planned` and In Progress (`Preparing Bid`). */
export function isPreSubmissionStatus(status?: string | null): boolean {
  return status === 'Under Review' || status === 'Planned' || status === 'Preparing Bid';
}
