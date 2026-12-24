/** Portal row numbers from GET /api/portals/activity, plus the chip for the new health states. */
import type { PortalActivity } from '../../../../shared/portalHealth';
import { Chip } from '../../../ui';
import { formatRelativeAge } from '../../../utils/format';

/** Health states that get their own chip on the row (Blocked, Page empty and Not checked yet already have one). */
const CHIP_STATES = new Set(['quiet', 'incomplete', 'documents_failing', 'layout_changed']);

export function PortalHealthChip({ activity }: { activity: PortalActivity | undefined }) {
  if (!activity || !CHIP_STATES.has(activity.health.state)) return null;
  return (
    <Chip tone="warn" title={activity.health.line}>
      {activity.health.label}
    </Chip>
  );
}

/** "Listed last scan 42 · New this week 3 · Relevant open 5 (4 with documents, 1 missing) · ..." */
export function portalActivityFacts(a: PortalActivity): string[] {
  const facts: string[] = [];
  if (a.health.state === 'layout_changed') facts.push(a.health.line);
  if (a.listedLastScan !== null && a.listedLastScan !== undefined) facts.push(`Listed last scan ${a.listedLastScan}`);
  facts.push(`New this week ${a.newThisWeek}`);
  facts.push(
    a.relevantOpen > 0
      ? `Relevant open ${a.relevantOpen} (${a.relevantWithDocuments} with documents, ${a.failedDocuments} failed)`
      : 'Relevant open 0'
  );
  // Not failures: small text, so a portal that publishes only notices does not look broken (DR-2).
  if (a.noticeOnly > 0) facts.push(`${a.noticeOnly} notice only (portal published no files)`);
  if (a.needsSignIn > 0) facts.push(`${a.needsSignIn} need a portal sign-in`);
  facts.push(formatRelativeAge(a.lastNewListingAt, { prefix: 'Last new listing', empty: 'No new listing yet' }));
  if (a.pages_available) facts.push(`Pages read ${a.pages_scanned ?? 0} of ${a.pages_available}`);
  else if (a.pages_scanned) facts.push(`Pages read ${a.pages_scanned}`);
  facts.push(formatRelativeAge(a.lastGoodScanAt, { prefix: 'Last good scan', empty: 'No good scan yet' }));
  return facts;
}

export function PortalActivityLine({ activity }: { activity: PortalActivity | undefined }) {
  if (!activity) return null;
  return (
    <div data-testid="portal-activity" className="mt-0.5 text-caption text-ink-muted">
      {portalActivityFacts(activity).join(' · ')}
    </div>
  );
}
