import { RotateCcw, Trash2 } from 'lucide-react';
import type { ActiveDocumentJobView, FailedDocumentJobItem } from '../../../shared/backgroundTasks';
import { Button, Chip, Panel } from '../../ui';

interface DocumentQueueTableProps {
  activeJobs: ActiveDocumentJobView[];
  failedJobs: FailedDocumentJobItem[];
  busyJobId: string | null;
  onOpenTender: (tenderId: string) => void;
  onRetryFailed: (jobId: string) => void;
  onDismissFailed: (jobId: string) => void;
}

export function DocumentQueueTable({
  activeJobs,
  failedJobs,
  busyJobId,
  onOpenTender,
  onRetryFailed,
  onDismissFailed
}: DocumentQueueTableProps) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel className="flex flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">Active &amp; waiting queue</h3>
          <Chip tone={activeJobs.length > 0 ? 'accent' : 'neutral'}>{activeJobs.length}</Chip>
        </div>

        {activeJobs.length === 0 ? (
          <p className="text-xs text-ink-muted">No document downloads are currently queued or processing.</p>
        ) : (
          <ul className="divide-y divide-line">
            {activeJobs.map(job => (
              <li key={job.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onOpenTender(job.tender_id)}
                    className="truncate text-left text-xs font-semibold text-accent hover:underline"
                    title={job.tender_title}
                  >
                    {job.tender_title}
                  </button>
                  <div className="mt-0.5 truncate text-2xs text-ink-muted" title={job.doc_url}>
                    {job.portal_name ? `${job.portal_name} · ` : ''}
                    {job.doc_label || job.doc_url}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Chip tone={job.status === 'processing' ? 'accent' : 'warn'}>
                    {job.status === 'processing'
                      ? 'Downloading'
                      : job.defer_reason
                        ? `Deferred (${job.defer_reason})`
                        : 'Pending'}
                  </Chip>
                  <span className="font-mono text-2xs text-ink-muted">
                    {job.attempts}/{job.max_attempts}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel className="flex flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">Failed downloads</h3>
          <Chip tone={failedJobs.length > 0 ? 'danger' : 'neutral'}>{failedJobs.length}</Chip>
        </div>

        {failedJobs.length === 0 ? (
          <p className="text-xs text-ink-muted">No failed document downloads.</p>
        ) : (
          <ul className="divide-y divide-line">
            {failedJobs.map(job => {
              const busy = busyJobId === job.id;
              return (
                <li key={job.id} className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => onOpenTender(job.tender_id)}
                        className="truncate text-left text-xs font-semibold text-accent hover:underline"
                        title={job.tender_title}
                      >
                        {job.tender_title}
                      </button>
                      <div className="mt-0.5 truncate text-2xs text-ink-muted" title={job.doc_url}>
                        {job.portal_name ? `${job.portal_name} · ` : ''}
                        {job.doc_label || job.doc_url}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => onRetryFailed(job.id)}
                        title="Retry download"
                      >
                        <RotateCcw aria-hidden="true" className="h-3 w-3" />
                        Retry
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => onDismissFailed(job.id)}
                        title="Dismiss failed job"
                      >
                        <Trash2 aria-hidden="true" className="h-3 w-3" />
                        Dismiss
                      </Button>
                    </div>
                  </div>
                  {job.last_error && (
                    <p className="rounded bg-danger-soft px-2 py-1 text-2xs text-danger">{job.last_error}</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}
