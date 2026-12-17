import type { OpportunityStatus, Tender } from '../../../shared/types';
import { stageOf } from '../pipeline/pipelineModel';

/** The tracked stages that have a Proposal Studio workspace (Passed and Cancelled do not). */
export const STUDIO_STATUSES: OpportunityStatus[] = [
  'Under Review',
  'Planned',
  'Preparing Bid',
  'Submitted',
  'Won',
  'Lost'
];

export type StudioStageFilter = 'all' | OpportunityStatus;

export const STUDIO_STAGE_OPTIONS: { id: StudioStageFilter; label: string }[] = [
  { id: 'all', label: 'All stages' },
  ...STUDIO_STATUSES.map(status => ({ id: status, label: stageOf(status)?.label ?? status }))
];

const closingMs = (t: Pick<Tender, 'closing_date'>) => (t.closing_date ? Date.parse(t.closing_date) : Infinity);
const isFinished = (t: Pick<Tender, 'pipeline_status'>) => t.pipeline_status === 'Won' || t.pipeline_status === 'Lost';

/** Tracked opportunities for the left list: open bids first by nearest deadline, finished ones last. */
export function studioOpportunities(tenders: Tender[], stage: StudioStageFilter): Tender[] {
  return tenders
    .filter(t => STUDIO_STATUSES.includes(t.pipeline_status) && (stage === 'all' || t.pipeline_status === stage))
    .sort((a, b) => Number(isFinished(a)) - Number(isFinished(b)) || closingMs(a) - closingMs(b));
}

export const draftCountLabel = (count: number) => `${count} ${count === 1 ? 'draft' : 'drafts'}`;
