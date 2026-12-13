import type { Tender } from '../../../shared/types';
import { FIT_INBOX_MIN } from '../../../shared/tenderFit';
import { Chip } from '../../ui';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

/** What the AI fit check said about a listing (tender or Filtered out row), MATCH-10. */
type Scored = Pick<Tender, 'fit_score' | 'fit_reason'>;

export function FitScoreChip({ item }: { item: Scored }) {
  if (item.fit_score === null || item.fit_score === undefined) return null;
  return (
    <Chip
      className="shrink-0"
      tone={item.fit_score >= FIT_INBOX_MIN ? 'accent' : 'warn'}
      title={item.fit_reason || undefined}
    >
      AI fit {item.fit_score}
    </Chip>
  );
}

/** Row chips: the score, "AI rescue" for a tender brought back, or "AI check pending" while one is due. */
export function FitRowChips({ tender, active }: { tender: Tender; active: boolean }) {
  const waiting =
    active &&
    !tender.fit_checked_at &&
    tender.fit_score == null &&
    tender.pipeline_status === 'New Opportunity' &&
    tender.portal_id !== 'manual';
  return (
    <>
      {Boolean(tender.fit_rescued) && (
        <Chip className="shrink-0" tone="accent" title="Brought back from Filtered out by the AI fit check">
          AI rescue
        </Chip>
      )}
      <FitScoreChip item={tender} />
      {waiting && (
        <Chip className="shrink-0" title="The AI fit check has not scored this tender yet">
          AI check pending
        </Chip>
      )}
    </>
  );
}

/** Detail pane section: score, sector, work type and the one-line reason. */
export function FitSummary({ tender }: { tender: Tender }) {
  if (tender.fit_score === null || tender.fit_score === undefined) return null;
  const facts = [tender.fit_sector, tender.fit_work_type].filter(Boolean).join(' · ');
  return (
    <div className="order-2" data-testid="fit-summary">
      <h3 className={`mb-2 ${SECTION_LABEL_CLASS}`}>AI fit check</h3>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <FitScoreChip item={tender} />
        {facts && <span className="font-semibold">{facts}</span>}
      </div>
      {tender.fit_reason && <p className="mt-1.5 text-sm text-ink-muted">{tender.fit_reason}</p>}
      {Boolean(tender.fit_rescued) && (
        <p className="mt-1 text-xs text-ink-muted">
          Brought back from Filtered out: no keyword matched, but it fits your line of work.
        </p>
      )}
    </div>
  );
}
