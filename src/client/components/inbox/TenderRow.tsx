import { AlertMarker } from '../alerts/AlertMarker';
import { memo } from 'react';
import { Bookmark, Sparkles } from 'lucide-react';
import { Tender } from '../../../shared/types';
import { Chip, DeadlineChip, DocStatusChip, ScoreMeter } from '../../ui';
import { asList, isSemanticKeyword } from '../../utils/format';
import { getTenderDocProcessingState } from './detailHelpers';
import { FitRowChips } from './FitInfo';
import { EligibilityChip } from './EligibilityInfo';
import { AlsoInTag } from '../shell/profile/AlsoInTag';

interface TenderRowProps {
  tender: Tender;
  /** Whether the document queue is working on this tender (a boolean, so SSE updates skip unchanged rows). */
  inActiveQueue?: boolean;
  selected: boolean;
  unread: boolean;
  /** The AI fit check can run, so unscored tenders are marked as waiting for it. */
  fitActive?: boolean;
  /** Called with the row's tender id, so one stable handler can serve every row. */
  onSelect: (id: string) => void;
}

/*
  Two-line row: the title first (up to two lines; one line in Compact display size)
  with the deadline right-aligned beside it, then one line with the organisation,
  portal and domain tracks (truncated), status chips, the match-score meter, the
  estimated value and the document / amendment / bookmark indicators. Compact also
  tightens the padding and drops the estimated value.

  Memoised: a row re-renders only when its own props change, so selecting another row or a
  list-level state change does not repaint the whole list.
*/
export const TenderRow = memo(function TenderRow(props: TenderRowProps) {
  const { tender, inActiveQueue = false, selected, unread, fitActive = false, onSelect } = props;
  const tracks = asList<string>(tender.domain_tracks);
  const keywords = asList<string>(tender.matched_keywords);
  const docState = getTenderDocProcessingState(tender, inActiveQueue);
  const isSemanticMatch = keywords.some(isSemanticKeyword);
  // Only the organisation is shown: the category already gives the group and the detail shows the
  // portal. The full line stays in the tooltip.
  const meta = [tender.organization, tender.portal_name, ...tracks].filter(Boolean).join(' · ');

  return (
    <button
      onClick={() => onSelect(tender.id)}
      data-tender-id={tender.id}
      aria-current={selected ? 'true' : undefined}
      className={`relative block w-full cursor-pointer border-b border-line px-4 py-2.5 text-left transition-colors compact:px-3 compact:py-1.5 ${
        selected ? 'bg-accent-soft' : 'hover:bg-surface-2'
      }`}
    >
      <div className="flex items-start gap-2">
        {/* The dot's slot is always reserved so titles line up whether or not a row is unread */}
        {unread ? (
          <>
            <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" title="Unread tender" />
            <span className="sr-only">Unread: </span>
          </>
        ) : (
          <span aria-hidden="true" className="w-2 shrink-0" />
        )}
        <span className="line-clamp-2 min-w-0 flex-1 text-sm font-semibold leading-snug compact:line-clamp-1">
          {tender.title}
        </span>
        <DeadlineChip closingDate={tender.closing_date} className="ml-auto shrink-0" />
      </div>

      <div className="mt-1 flex items-center gap-1.5 pl-4 compact:mt-0.5" data-testid="row-meta">
        <span className="min-w-0 flex-1 truncate text-xs text-ink-muted" title={meta}>
          {tender.organization || tender.portal_name}
        </span>
        {Boolean(tender.needs_review) && (
          <Chip tone="danger" title="A change (such as an amendment) needs checking">
            Check change
          </Chip>
        )}
        {tender.pipeline_status === 'Watching' && <Chip tone="warn">Watching</Chip>}
        {isSemanticMatch && (
          <span className="shrink-0 rounded bg-accent-soft px-1.5 py-0.5 text-2xs font-semibold text-accent">
            <Sparkles aria-hidden="true" className="mr-0.5 inline h-3 w-3 align-[-2px]" />
            Semantic
          </span>
        )}
        <FitRowChips tender={tender} active={fitActive} />
        <EligibilityChip tender={tender} />
        <AlsoInTag tenderId={tender.id} />
        {tender.match_score > 0 && <ScoreMeter score={tender.match_score} />}
        {tender.estimated_value && (
          // Shown only on wide (1920px+) screens and never in Compact, where the row has room for it.
          <span className="shrink-0 compact:hidden">
            <span className="hidden rounded bg-surface-2 px-1.5 py-0.5 font-mono text-2xs font-medium text-ink min-[120rem]:inline-block">
              {tender.estimated_value}
            </span>
          </span>
        )}
        <span className="flex shrink-0 items-center gap-1.5">
          <DocStatusChip
            kind={docState.kind}
            shortLabel={docState.shortLabel}
            title={docState.bannerTitle}
            testId="row-doc-status"
          />
          <AlertMarker tenderId={tender.id} amended={Boolean(tender.has_corrigendum)} />
          {Boolean(tender.is_bookmarked) && (
            <Bookmark className="h-4 w-4 fill-current text-accent" aria-label="Bookmarked" />
          )}
        </span>
      </div>
    </button>
  );
});
