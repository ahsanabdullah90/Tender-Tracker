import { memo } from 'react';
import { Paperclip, TriangleAlert, Bookmark, Sparkles } from 'lucide-react';
import { Tender, DocumentQueueStatus } from '../../../shared/types';
import { Chip, DeadlineChip, DocStatusChip, ScoreMeter } from '../../ui';
import { asList, isSemanticKeyword } from '../../utils/format';
import { getTenderDocProcessingState } from './Detail';

interface TenderRowProps {
  tender: Tender;
  docQueue?: DocumentQueueStatus;
  selected: boolean;
  unread: boolean;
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
export const TenderRow = memo(function TenderRow({ tender, docQueue, selected, unread, onSelect }: TenderRowProps) {
  const tracks = asList<string>(tender.domain_tracks);
  const keywords = asList<string>(tender.matched_keywords);
  const files = asList<{ label?: string; localPath: string }>(tender.cached_dossiers);
  const docState = getTenderDocProcessingState(tender, docQueue);
  const isSemanticMatch = keywords.some(isSemanticKeyword);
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
          {meta}
        </span>
        {Boolean(tender.needs_review) && <Chip tone="danger">Review</Chip>}
        {tender.pipeline_status === 'Watching' && <Chip tone="warn">Watching</Chip>}
        {isSemanticMatch && (
          <span className="shrink-0 rounded bg-accent-soft px-1.5 py-0.5 text-2xs font-semibold text-accent">
            <Sparkles aria-hidden="true" className="mr-0.5 inline h-3 w-3 align-[-2px]" />
            Semantic
          </span>
        )}
        {typeof tender.shortlist_score === 'number' && (
          <Chip
            tone={tender.shortlist_score >= 75 ? 'ok' : tender.shortlist_score >= 50 ? 'accent' : 'neutral'}
            title={
              tender.shortlist_reason
                ? `${tender.shortlist_reason} (${tender.shortlist_source || 'local'})`
                : 'Shortlist fit score'
            }
          >
            Fit {tender.shortlist_score}
          </Chip>
        )}
        {tender.match_score > 0 && <ScoreMeter score={tender.match_score} />}
        {tender.estimated_value && (
          <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-2xs font-medium text-ink compact:hidden">
            {tender.estimated_value}
          </span>
        )}
        <span className="flex shrink-0 items-center gap-1.5">
          <DocStatusChip
            kind={docState.kind}
            shortLabel={docState.shortLabel}
            title={docState.bannerTitle}
            testId="row-doc-status"
          />
          {files.length > 0 && (
            <span
              className="inline-flex items-center gap-0.5 font-mono text-xs text-ink-muted"
              title={`${files.length} attached document(s)`}
              aria-label={`${files.length} attached document(s)`}
            >
              <Paperclip className="h-3.5 w-3.5" />
              {files.length}
            </span>
          )}
          {Boolean(tender.has_corrigendum) && <TriangleAlert className="h-4 w-4 text-warn" aria-label="Amended" />}
          {Boolean(tender.is_bookmarked) && (
            <Bookmark className="h-4 w-4 fill-current text-accent" aria-label="Bookmarked" />
          )}
        </span>
      </div>
    </button>
  );
});
