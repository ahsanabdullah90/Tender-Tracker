import { Archive, Inbox, RotateCw, TriangleAlert } from 'lucide-react';
import { Button, EmptyState, LoadingRegion, Panel, Skeleton } from '../../ui';

// At lg+ the split fills the space left under the toolbars (never less than 16rem; the column scrolls below that).
// At >=1920px the list is 420-640px wide and the wider detail pane splits into reading + Documents/Notes columns.
export const SPLIT_GRID_CLASS =
  'grid items-start gap-4 lg:min-h-64 lg:flex-1 lg:grid-cols-[minmax(340px,2fr)_3fr] lg:grid-rows-[minmax(0,1fr)] lg:items-stretch min-[120rem]:grid-cols-[minmax(420px,min(30%,640px))_minmax(0,1fr)]';
export const SPLIT_PANE_CLASS = 'lg:min-h-0';
const SKELETON_ROWS = 6;

/** Placeholder list/detail split shown until the first Inbox load finishes. */
export function InboxSkeleton() {
  return (
    <LoadingRegion label="Loading tenders…" className={SPLIT_GRID_CLASS}>
      <Panel className={`overflow-hidden ${SPLIT_PANE_CLASS}`}>
        {Array.from({ length: SKELETON_ROWS }, (_, i) => (
          <div
            key={i}
            data-testid="tender-row-skeleton"
            className="space-y-2 border-b border-line px-4 py-3.5 last:border-b-0"
          >
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-3 w-1/2" />
            <div className="flex gap-2 pt-1">
              <Skeleton className="h-5 w-24 rounded-full" />
              <Skeleton className="h-5 w-16 rounded-full" />
            </div>
          </div>
        ))}
      </Panel>
      <Panel className={`hidden space-y-3 p-6 lg:block ${SPLIT_PANE_CLASS}`}>
        <Skeleton className="h-6 w-3/4" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="mt-6 h-24 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </Panel>
    </LoadingRegion>
  );
}

/** Banner above the list when closed tenders are hidden: Delete now or Show closed. */
export function HiddenClosedBanner({
  count,
  deleting,
  disabled,
  onDelete,
  onShowClosed
}: {
  count: number;
  deleting: boolean;
  disabled: boolean;
  onDelete: () => void;
  onShowClosed: () => void;
}) {
  return (
    <div className="flex items-center justify-between border-b border-line bg-surface-2 px-4 py-2 text-xs">
      <span className="text-ink-muted">
        <Archive aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-3px]" />
        <strong className="text-ink font-semibold">{count}</strong> closed tender(s) hidden
      </span>
      <div className="flex items-center gap-2">
        <Button variant="link-danger" size="inline" onClick={onDelete} disabled={disabled}>
          {deleting ? 'Deleting…' : 'Delete now'}
        </Button>
        <span aria-hidden="true" className="text-line">
          •
        </span>
        <Button variant="link" size="inline" onClick={onShowClosed}>
          Show closed
        </Button>
      </div>
    </div>
  );
}

/** First Inbox load failed: explain and offer Retry. */
export function InboxLoadError({ message, onRetry }: { message?: string | null; onRetry?: () => void }) {
  return (
    <Panel className="flex-1">
      <EmptyState
        icon={<TriangleAlert className="h-8 w-8 text-danger" />}
        title="Couldn't load your Inbox"
        body={
          message
            ? `${message} Check that Tender Tracker is still running, then try again.`
            : 'Check that Tender Tracker is still running, then try again.'
        }
        action={
          onRetry ? (
            <Button variant="primary" onClick={onRetry}>
              <RotateCw className="h-4 w-4" />
              Retry
            </Button>
          ) : undefined
        }
      />
    </Panel>
  );
}

/** No tenders to show: the Inbox is clear, filters hide everything, or only closed tenders are left. */
export function InboxEmpty({
  filtering,
  hiddenClosedCount,
  showClosedTenders,
  onShowClosed,
  review = false
}: {
  /** The Review list of the AI fit check is open. */
  review?: boolean;
  filtering: boolean;
  hiddenClosedCount: number;
  showClosedTenders: boolean;
  onShowClosed: () => void;
}) {
  const closedHidden = hiddenClosedCount > 0 && !showClosedTenders;
  return (
    <Panel className="flex-1">
      <EmptyState
        icon={<Inbox className="h-8 w-8" />}
        title={filtering ? 'Nothing matches these filters' : review ? 'Nothing in Review' : 'Your Inbox is clear'}
        body={
          closedHidden
            ? `${hiddenClosedCount} closed tender(s) are hidden because their deadline has passed.`
            : filtering
              ? 'Try removing a filter or clearing the search.'
              : review
                ? 'Tenders the AI fit check is unsure about appear here.'
                : 'New tenders from your portals will appear here after the next scan.'
        }
        action={
          closedHidden ? (
            <Button variant="ghost" onClick={onShowClosed}>
              Show closed
            </Button>
          ) : undefined
        }
      />
    </Panel>
  );
}
