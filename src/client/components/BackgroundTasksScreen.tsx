import type { ReactNode } from 'react';
import { RefreshCw, ScanSearch, Wifi, WifiOff } from 'lucide-react';
import type { ScanStatus } from '../../shared/types';
import { Button, Chip, LoadingRegion, Panel, Skeleton } from '../ui';
import { DocumentQueueTable } from './tasks/DocumentQueueTable';
import { TaskCard } from './tasks/TaskCard';
import { useBackgroundTasks } from './tasks/useBackgroundTasks';
import { SECTION_LABEL_CLASS } from '../ui/panels';

interface BackgroundTasksScreenProps {
  scanStatus: ScanStatus;
  checkingNetwork?: boolean;
  onRunQuickScan: () => void;
  onRunDeepScan: () => void;
  onRecheckNetwork?: () => void;
  onOpenTender: (tenderId: string) => void;
  headerActions?: ReactNode;
}

function activityTone(level: 'info' | 'success' | 'warn' | 'error'): 'accent' | 'ok' | 'warn' | 'danger' {
  if (level === 'success') return 'ok';
  if (level === 'warn') return 'warn';
  if (level === 'error') return 'danger';
  return 'accent';
}

export function BackgroundTasksScreen({
  scanStatus,
  checkingNetwork = false,
  onRunQuickScan,
  onRunDeepScan,
  onRecheckNetwork,
  onOpenTender,
  headerActions
}: BackgroundTasksScreenProps) {
  const {
    snapshot,
    loading,
    error,
    busyTaskId,
    busyJobId,
    refresh,
    runTask,
    cancelTask,
    retryFailedJob,
    dismissFailedJob
  } = useBackgroundTasks(scanStatus);

  const summary = snapshot?.summary;
  const offline = summary?.networkStatus === 'offline';
  const liveStatusText = snapshot
    ? `${summary?.runningCount ?? 0} running, ${summary?.queuedItemsCount ?? 0} queued, ${summary?.failedJobsCount ?? 0} failed`
    : 'Loading background tasks';

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-ink">Background tasks</h1>
          <p className="mt-1 text-xs text-ink-muted">
            Live progress for portal scans, document downloads, AI summaries, fit scoring, embeddings, and sync workers.
          </p>
          <p role="status" aria-live="polite" className="sr-only">
            {liveStatusText}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={scanStatus.isScanning || offline} onClick={onRunQuickScan}>
            <ScanSearch aria-hidden="true" className="h-3.5 w-3.5" />
            Quick scan
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={scanStatus.isScanning || offline || summary?.heavyTasksAllowed === false}
            onClick={onRunDeepScan}
          >
            Deep scan
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void refresh()}>
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
            Refresh
          </Button>
          {headerActions}
        </div>
      </header>

      {error && <Panel className="border-danger/30 bg-danger-soft p-3 text-xs text-danger">{error}</Panel>}

      {loading && !snapshot ? (
        <LoadingRegion label="Loading background tasks">
          <Skeleton className="h-32 w-full" />
        </LoadingRegion>
      ) : snapshot ? (
        <>
          <section aria-label="Background task summary" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Panel className="p-4">
              <div className={`${SECTION_LABEL_CLASS}`}>Running now</div>
              <div className="mt-1 font-mono text-2xl font-bold text-ink">{snapshot.summary.runningCount}</div>
            </Panel>
            <Panel className="p-4">
              <div className={`${SECTION_LABEL_CLASS}`}>Queued items</div>
              <div className="mt-1 font-mono text-2xl font-bold text-ink">{snapshot.summary.queuedItemsCount}</div>
            </Panel>
            <Panel className="p-4">
              <div className={`${SECTION_LABEL_CLASS}`}>Failed jobs</div>
              <div
                className={`mt-1 font-mono text-2xl font-bold ${snapshot.summary.failedJobsCount > 0 ? 'text-danger' : 'text-ink'}`}
              >
                {snapshot.summary.failedJobsCount}
              </div>
            </Panel>
            <Panel className="flex flex-col justify-between gap-2 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className={`${SECTION_LABEL_CLASS}`}>Network &amp; heavy tasks</span>
                {offline ? (
                  <WifiOff aria-hidden="true" className="h-4 w-4 text-danger" />
                ) : (
                  <Wifi aria-hidden="true" className="h-4 w-4 text-ok" />
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">{snapshot.summary.networkMessage}</span>
                {onRecheckNetwork && (
                  <Button size="sm" variant="ghost" disabled={checkingNetwork} onClick={onRecheckNetwork}>
                    Recheck
                  </Button>
                )}
              </div>
            </Panel>
          </section>

          <section aria-label="Subsystems" className="grid gap-4 md:grid-cols-2">
            {snapshot.tasks.map(task => (
              <TaskCard
                key={task.id}
                task={task}
                busyTaskId={busyTaskId}
                onRunTask={id => void runTask(id)}
                onCancelTask={id => void cancelTask(id)}
              />
            ))}
          </section>

          <DocumentQueueTable
            activeJobs={snapshot.activeDocumentJobs}
            failedJobs={snapshot.failedDocumentJobs}
            busyJobId={busyJobId}
            onOpenTender={onOpenTender}
            onRetryFailed={id => void retryFailedJob(id)}
            onDismissFailed={id => void dismissFailedJob(id)}
          />

          <Panel className="flex flex-col gap-3 p-4">
            <h2 className="text-sm font-semibold text-ink">Recent activity</h2>
            {snapshot.recentActivity.length === 0 ? (
              <p className="text-xs text-ink-muted">No manual task runs recorded in this session yet.</p>
            ) : (
              <ul className="divide-y divide-line">
                {snapshot.recentActivity.map(entry => (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Chip tone={activityTone(entry.level)}>{entry.taskTitle}</Chip>
                      <span className="truncate text-xs text-ink">{entry.message}</span>
                    </div>
                    <span className="font-mono text-2xs text-ink-muted">
                      {new Date(entry.at).toLocaleTimeString('en-GB', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        timeZone: 'Asia/Karachi'
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      ) : null}
    </div>
  );
}
