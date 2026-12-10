import type { KnowledgeCard, PortalHealth, Tender, OpportunityStatus } from '../../../shared/types';
import { isInboxTenderStatus } from '../../../shared/types';
import { isReviewTender } from '../../../shared/tenderFit';
import { isPortalOffline } from '../../utils/format';

/*
  Pure selectors for the Today page. They work on the same lists the rest of the
  app already loads (/api/tenders, /api/portals, /api/vault/warnings), so Today
  needs no endpoint of its own.
*/

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Stages where a deadline still matters: the Inbox plus the pipeline stages before submission. */
export const DEADLINE_STATUSES: readonly OpportunityStatus[] = [
  'New Opportunity',
  'Watching',
  'Under Review',
  'Planned',
  'Preparing Bid'
];

export type VaultWarning = Pick<KnowledgeCard, 'id' | 'title'> & {
  valid_until?: string | null;
  is_expired?: boolean;
};

function timeOf(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  return new Date(iso).getTime();
}

/** Open tenders whose deadline falls between now and `days` from now, soonest first (not Review-tab ones). */
export function closingWithinDays(tenders: Tender[], days: number, now: number): Tender[] {
  const end = now + days * DAY;
  return tenders
    .filter(t => DEADLINE_STATUSES.includes(t.pipeline_status))
    .filter(t => !(isInboxTenderStatus(t.pipeline_status) && isReviewTender(t)))
    .filter(t => {
      const ms = timeOf(t.closing_date);
      return Number.isFinite(ms) && ms > now && ms <= end;
    })
    .sort((a, b) => timeOf(a.closing_date) - timeOf(b.closing_date));
}

/** Inbox tenders first seen in the last `hours`, newest first. */
export function newMatchesSince(tenders: Tender[], hours: number, now: number): Tender[] {
  const start = now - hours * HOUR;
  return tenders
    .filter(t => isInboxTenderStatus(t.pipeline_status) && !isReviewTender(t))
    .filter(t => {
      const ms = timeOf(t.created_at);
      return Number.isFinite(ms) && ms >= start && ms <= now + HOUR;
    })
    .sort((a, b) => timeOf(b.created_at) - timeOf(a.created_at));
}

/** Portals that block work (human verification) or are not responding. */
export function portalsNeedingAttention(portals: PortalHealth[]): {
  hitl: PortalHealth[];
  offline: PortalHealth[];
} {
  const hitl = portals.filter(p => p.status === 'hitl_required');
  const offline = portals.filter(p => p.status !== 'hitl_required' && isPortalOffline(p));
  return { hitl, offline };
}

/** "Expired" or "Expires 12 Jan 2027" for a Firm Vault certificate warning. */
export function describeVaultWarning(w: VaultWarning): string {
  if (w.is_expired) return 'Expired';
  if (!w.valid_until) return 'Expiring soon';
  const ms = timeOf(w.valid_until);
  if (!Number.isFinite(ms)) return `Expires ${w.valid_until}`;
  return `Expires ${new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}
