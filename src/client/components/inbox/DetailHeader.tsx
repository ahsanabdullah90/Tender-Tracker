import React from 'react';
import {
  Bookmark,
  Calendar,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  MoreHorizontal,
  RotateCw,
  Trash2,
  TriangleAlert
} from 'lucide-react';
import { isPostSubmissionStatus, type Tender } from '../../../shared/types';
import { URGENT_WINDOW_MS } from '../../utils/deadlineWindows';
import { formatDateTime } from '../../utils/format';
import { isReviewTender } from '../../../shared/tenderFit';
import { isSafeHttpUrl } from '../../../shared/documentUtils';
import { Button, Chip, MenuButton, useToast } from '../../ui';
import { copyTextBestEffort, notifyEpadsOpen, resolvePortalLaunchUrl } from '../../utils/portalLinks';
import { BidOutcomeLine } from '../pipeline/BidOutcomeLine';
import { BidFolderButton } from './BidFolderButton';
import { DocStateLine } from './DocStateLine';
import { EligibilityChip } from './EligibilityInfo';
import { AlsoInTag } from '../shell/profile/AlsoInTag';
import { withProfileQuery } from '../../utils/profileContext';
import { deadlineProvenance, formatCountdown, getTenderDocProcessingState, humanReviewReason } from './detailHelpers';
import { useTick } from '../../utils/hooks';

function LiveCountdown({ closingDate }: { closingDate: string | null }) {
  const now = useTick(1000);
  const countdown = formatCountdown(closingDate);
  if (!countdown) return null;
  const urgent = closingDate ? new Date(closingDate).getTime() - now < URGENT_WINDOW_MS : false;
  return (
    <div>
      <div className="text-xs text-ink-muted">Time left</div>
      <div className={`font-mono text-sm font-semibold ${urgent ? 'text-danger' : ''}`}>{countdown}</div>
    </div>
  );
}

/**
 * "Result expected" date, shown from Submitted onwards. It saves on blur or Enter, not on every
 * change, because stepping through a native date field's day, month and year fires several changes.
 */
function ResultDateField({ value, onSave }: { value: string; onSave: (date: string | null) => void }) {
  const [draft, setDraft] = React.useState(value);
  const [prevValue, setPrevValue] = React.useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    setDraft(value);
  }
  const commit = () => {
    if (draft !== value) onSave(draft || null);
  };
  return (
    <label>
      <div className="text-xs text-ink-muted">Result expected</div>
      <input
        type="date"
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') commit();
        }}
        className="h-8 rounded-lg border border-line bg-surface px-2 font-mono text-sm"
      />
    </label>
  );
}

interface DetailHeaderProps {
  tender: Tender;
  provenance: ReturnType<typeof deadlineProvenance>;
  docState: ReturnType<typeof getTenderDocProcessingState>;
  reviewBusy: boolean;
  fetchingDocs: boolean;
  retryingDocs: boolean;
  refreshing: boolean;
  copiedSummary: boolean;
  stageActions?: React.ReactNode;
  onTrack?: () => void;
  onWatch?: () => void;
  onPass?: () => void;
  /** Offered on a tender in the Review list (AI fit check). */
  onKeepInInbox?: () => void;
  onSetResultDate?: (date: string | null) => void;
  onConfirmReview: () => void;
  onToggleBookmark: () => void;
  onFetchDocuments: () => void;
  onRetryDocuments: () => void;
  onRefreshTender: () => void;
  onCopySummary: () => void;
  onDeleteRequest: () => void;
}

/** Top header & primary action toolbar for the tender Detail pane. */
export function DetailHeader({
  tender,
  provenance,
  docState,
  reviewBusy,
  fetchingDocs,
  retryingDocs,
  refreshing,
  copiedSummary,
  stageActions,
  onTrack,
  onWatch,
  onPass,
  onKeepInInbox,
  onSetResultDate,
  onConfirmReview,
  onToggleBookmark,
  onFetchDocuments,
  onRetryDocuments,
  onRefreshTender,
  onCopySummary,
  onDeleteRequest
}: DetailHeaderProps) {
  const toast = useToast();
  const isWatching = tender.pipeline_status === 'Watching';
  const docFetchFailed = tender.doc_fetch_status === 'failed' || tender.doc_fetch_status === 'partial';
  const passAsCancelled = Boolean(tender.review_reason?.startsWith('corrigendum_cancelled'));

  return (
    <div className="border-b border-line px-6 py-4" data-testid="detail-header">
      {Boolean(tender.needs_review) && (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger"
        >
          <span className="font-semibold">Check change: {humanReviewReason(tender.review_reason)}</span>
          <span className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={onConfirmReview} disabled={reviewBusy}>
              {reviewBusy ? 'Confirming…' : 'Confirm'}
            </Button>
            {/* A plain Pass here would repeat the Pass in the action bar; only the cancelled case differs */}
            {onPass && passAsCancelled && (
              <Button variant="danger" size="sm" onClick={onPass}>
                Pass as cancelled
              </Button>
            )}
          </span>
        </div>
      )}
      {onKeepInInbox && isReviewTender(tender) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
          <span className="font-semibold">
            In the Review list: AI fit {tender.fit_score ?? 'not scored'}
            {tender.fit_reason ? `. ${tender.fit_reason}` : ''}
          </span>
          <Button variant="secondary" size="sm" onClick={onKeepInInbox}>
            Move to Inbox
          </Button>
        </div>
      )}
      <div className="text-body-sm text-ink-muted">
        {tender.portal_name} ·{' '}
        {tender.reference_no ? (
          <button
            type="button"
            title="Copy reference number"
            onClick={() => {
              if (copyTextBestEffort(tender.reference_no)) {
                toast.info(`Copied ${tender.reference_no}`);
              }
            }}
            className="group inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 font-mono hover:bg-surface-2 hover:text-ink"
          >
            {tender.reference_no}
            <Copy aria-hidden="true" className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-100" />
          </button>
        ) : (
          <span className="font-mono">No reference</span>
        )}
        {tender.location && <> · {tender.location}</>}
      </div>
      <h2 className="mt-1 text-lg font-bold leading-snug">{tender.title}</h2>
      <AlsoInTag tenderId={tender.id} className="mt-1 inline-block" />
      {tender.eligibility_status && (
        <div className="mt-1">
          <EligibilityChip tender={tender} />
        </div>
      )}
      <div className="mt-1 text-sm text-ink-muted">{tender.organization}</div>

      <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
        <div>
          <div className="text-xs text-ink-muted">Closes</div>
          <div className="text-sm font-semibold">
            {tender.closing_date
              ? tender.closing_date_formatted && tender.closing_date_formatted !== 'Not Available'
                ? tender.closing_date_formatted
                : formatDateTime(tender.closing_date)
              : 'No deadline stated'}
          </div>
          <div className="mt-1">
            <span title={provenance.title} data-testid="deadline-provenance">
              <Chip tone={provenance.tone}>{provenance.label}</Chip>
            </span>
          </div>
        </div>
        <LiveCountdown closingDate={tender.closing_date} />
        {onSetResultDate && isPostSubmissionStatus(tender.pipeline_status) && (
          <ResultDateField value={tender.result_expected_date?.slice(0, 10) ?? ''} onSave={onSetResultDate} />
        )}
        <BidOutcomeLine tender={tender} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {stageActions ?? (
          <>
            <Button variant="primary" onClick={onTrack}>
              Track this bid
            </Button>
            {onWatch && (
              <Button
                variant="secondary"
                onClick={onWatch}
                className={
                  isWatching ? 'border-warn text-warn bg-warn-soft hover:bg-warn hover:text-warn-ink font-semibold' : ''
                }
                title={
                  isWatching
                    ? 'Currently watching for deadline extension. Click to stop watching.'
                    : 'Watch for deadline extension or corrigendum'
                }
              >
                <Eye className="h-4 w-4" />
                {isWatching ? 'Watching' : 'Watch for extension'}
              </Button>
            )}
            <Button onClick={onPass}>Pass</Button>
          </>
        )}
        <Button
          variant="ghost"
          onClick={onToggleBookmark}
          aria-pressed={Boolean(tender.is_bookmarked)}
          aria-label={tender.is_bookmarked ? 'Remove bookmark' : 'Bookmark'}
          title={tender.is_bookmarked ? 'Remove bookmark (B)' : 'Bookmark (B)'}
          className="px-3"
        >
          <Bookmark
            aria-hidden="true"
            className={`h-4 w-4 ${tender.is_bookmarked ? 'fill-current text-accent' : ''}`}
          />
        </Button>

        {isSafeHttpUrl(tender.direct_url) && (
          <a
            href={resolvePortalLaunchUrl(tender.direct_url)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open on portal"
            title="Open on portal (O)"
            onClick={() => notifyEpadsOpen(tender.direct_url, tender.reference_no, toast)}
            className="inline-flex h-10 items-center rounded-lg px-3 text-accent hover:bg-accent-soft"
          >
            <ExternalLink aria-hidden="true" className="h-4 w-4" />
          </a>
        )}

        <BidFolderButton tender={tender} />

        <MenuButton
          label="More actions"
          triggerTitle="More actions"
          triggerClassName="inline-flex h-10 cursor-pointer items-center gap-1 rounded-lg px-3 text-sm font-semibold text-ink-muted hover:bg-surface-2 hover:text-ink aria-expanded:bg-surface-2 aria-expanded:text-ink"
          triggerContent={
            <>
              <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
              More
            </>
          }
          items={[
            {
              id: 'fetch',
              label: fetchingDocs ? 'Fetching docs…' : 'Fetch documents',
              icon: <Download className="h-4 w-4" />,
              disabled: fetchingDocs,
              title: 'Download or refresh documents from this portal now',
              onSelect: onFetchDocuments
            },
            ...(docFetchFailed
              ? [
                  {
                    id: 'retry',
                    label: retryingDocs ? 'Retrying…' : 'Retry document fetch',
                    icon: <RotateCw className="h-4 w-4" />,
                    disabled: retryingDocs,
                    tone: 'warn' as const,
                    title: 'Some documents could not be downloaded from the portal. Try again.',
                    onSelect: onRetryDocuments
                  }
                ]
              : []),
            {
              id: 'refresh',
              label: refreshing ? 'Refreshing…' : 'Refresh info',
              icon: <RotateCw className="h-4 w-4" />,
              disabled: refreshing,
              title: 'Re-query portal and refresh tender info with AI',
              onSelect: onRefreshTender
            },
            {
              id: 'copy',
              label: 'Copy summary',
              icon: <Copy className="h-4 w-4" />,
              title: 'Copy formatted tender brief to clipboard',
              onSelect: onCopySummary
            },
            ...(tender.closing_date
              ? [
                  {
                    id: 'ics',
                    label: 'Add to calendar (.ics)',
                    icon: <Calendar className="h-4 w-4" />,
                    href: withProfileQuery(`/api/export/ics?tenderId=${encodeURIComponent(tender.id)}`),
                    download: true,
                    title: 'Download .ics calendar reminder (48h and 24h alerts)'
                  }
                ]
              : []),
            {
              id: 'delete',
              label: 'Delete tender',
              icon: <Trash2 className="h-4 w-4" />,
              tone: 'danger' as const,
              title: 'Permanently delete this tender and its dossier files',
              onSelect: onDeleteRequest
            }
          ]}
        />

        {copiedSummary && (
          <span role="status" className="inline-flex items-center gap-1 text-xs font-semibold text-ok">
            <Check aria-hidden="true" className="h-3.5 w-3.5" /> Copied!
          </span>
        )}
        {fetchingDocs && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-accent">
            <Download aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-bounce" /> Fetching docs…
          </span>
        )}
        {docState.kind === 'processing' && !fetchingDocs && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-accent">
            <RotateCw aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" /> {docState.bannerTitle}
          </span>
        )}
        {docState.kind === 'queued' && !fetchingDocs && (
          <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
            <RotateCw aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" /> Fetching documents in the
            background…
          </span>
        )}
        <DocStateLine tender={tender} />
        {docFetchFailed && !retryingDocs && (
          <span
            className="inline-flex items-center gap-1.5 text-xs font-medium text-warn"
            title={tender.doc_state_detail ?? undefined}
          >
            <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5" /> Some documents failed: retry from More
          </span>
        )}
        {refreshing && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-accent">
            <RotateCw aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" /> Refreshing…
          </span>
        )}
      </div>
    </div>
  );
}
