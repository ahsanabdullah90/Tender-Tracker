import { useEffect, useState } from 'react';
import type { KnowledgeCard, PortalHealth, Tender, OpportunityStatus } from '../../../shared/types';
import { isInboxTenderStatus } from '../../../shared/types';
import { isReviewTender, type TenderFitStatus } from '../../../shared/tenderFit';
import type { FitScorecard } from '../../../shared/fitScorecard';
import { apiJson } from '../../utils/apiClient';
import { formatDate, formatDateTime, isPortalOffline } from '../../utils/format';

/*
  Pure selectors for the Today page. They work on the same lists the rest of the
  app already loads (/api/tenders, /api/portals, /api/vault/warnings). Only the
  "Finding good fits" card loads data of its own (useFitCheckData).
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

/** What the Portals card says when no portal needs attention. A never-checked portal is not "responding" (D6-2), so it is named instead. */
export function portalsCardEmptyText(portals: PortalHealth[]): string {
  const unchecked = portals.filter(p => !p.last_scan_at).length;
  if (portals.length > 0 && unchecked === portals.length) return 'No portal has been checked yet.';
  if (unchecked > 0) return `All checked portals are responding. ${unchecked} not checked yet.`;
  return 'All portals are responding.';
}

/** "Fit check: last ran 9 Dec 2026, 09:28, 12 waiting". */
export function fitCheckLine(status: TenderFitStatus): string {
  const when =
    status.state === 'off'
      ? 'switched off'
      : status.lastRun
        ? `last ran ${formatDateTime(status.lastRun.at, 'at an unknown time')}`
        : 'has not run yet';
  return `Fit check: ${when}, ${status.pending} waiting`;
}

/** Why the fit check needs the operator's attention, or null. Switching it off is a choice, not a fault. */
export function fitCheckWarning(status: TenderFitStatus, now: number): string | null {
  if (status.state === 'off') return null;
  if (status.state === 'not_connected') {
    return 'The fit check is not connected, so new tenders are not being judged. Check Settings & data > AI Tools.';
  }
  if (status.lastRun?.error) return `The last fit check failed: ${status.lastRun.error}`;
  const ranWithinADay = now - timeOf(status.lastRun?.at) <= DAY;
  if (status.pending > 0 && !ranWithinADay) {
    return 'The fit check has not run for more than a day while tenders are waiting.';
  }
  return null;
}

/**
 * The fit check's status (`GET /api/storage` -> `ai_fit`) and scorecard, loaded again whenever
 * `refreshKey` changes. A failed request keeps the last answer: the rest of Today works without it.
 */
export function useFitCheckData(refreshKey: unknown): {
  status: TenderFitStatus | null;
  scorecard: FitScorecard | null;
} {
  const [status, setStatus] = useState<TenderFitStatus | null>(null);
  const [scorecard, setScorecard] = useState<FitScorecard | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiJson<{ ai_fit?: TenderFitStatus }>('/api/storage')
      .then(data => {
        if (!cancelled && data?.ai_fit?.state) setStatus(data.ai_fit);
      })
      .catch(() => {
        /* the card simply leaves the health line out */
      });
    apiJson<FitScorecard>('/api/fit/scorecard')
      .then(data => {
        if (!cancelled && data?.tracked && data.inbox) setScorecard(data);
      })
      .catch(() => {
        /* the card simply leaves the scorecard out */
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);
  return { status, scorecard };
}

/** "Expired" or "Expires 12 Jan 2027" for a Firm Vault certificate warning. */
export function describeVaultWarning(w: VaultWarning): string {
  if (w.is_expired) return 'Expired';
  if (!w.valid_until) return 'Expiring soon';
  const ms = timeOf(w.valid_until);
  if (!Number.isFinite(ms)) return `Expires ${w.valid_until}`;
  return `Expires ${formatDate(ms)}`;
}
