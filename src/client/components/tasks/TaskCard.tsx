import { Play, Square, AlertCircle } from 'lucide-react';
import {
  RUNNABLE_BACKGROUND_TASK_IDS,
  type BackgroundTaskMetric,
  type BackgroundTaskSnapshot,
  type BackgroundTaskState,
  type CancellableBackgroundTaskId,
  type RunnableBackgroundTaskId
} from '../../../shared/backgroundTasks';
import { Button, Chip, Panel } from '../../ui';

interface TaskCardProps {
  task: BackgroundTaskSnapshot;
  busyTaskId: RunnableBackgroundTaskId | null;
  onRunTask: (taskId: RunnableBackgroundTaskId) => void;
  onCancelTask?: (taskId: CancellableBackgroundTaskId) => void;
}

const RUNNABLE_SET = new Set<string>(RUNNABLE_BACKGROUND_TASK_IDS);

function stateChipTone(state: BackgroundTaskState): 'accent' | 'ok' | 'warn' | 'danger' | 'neutral' {
  if (state === 'running') return 'accent';
  if (state === 'queued' || state === 'paused') return 'warn';
  if (state === 'error') return 'danger';
  if (state === 'idle') return 'ok';
  return 'neutral';
}

function progressTone(state: BackgroundTaskState): 'good' | 'warn' | 'bad' | undefined {
  if (state === 'error') return 'bad';
  if (state === 'paused') return 'warn';
  if (state === 'idle') return 'good';
  return undefined;
}

function metricValueClass(tone?: BackgroundTaskMetric['tone']): string {
  if (tone === 'good') return 'text-ok';
  if (tone === 'warn') return 'text-warn';
  if (tone === 'bad') return 'text-danger';
  if (tone === 'accent') return 'text-accent';
  return 'text-ink';
}

function formatLastRun(iso: string | null): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Karachi'
  });
}

export function TaskCard({ task, busyTaskId, onRunTask, onCancelTask }: TaskCardProps) {
  const isRunnable = RUNNABLE_SET.has(task.id);
  const isBusy = busyTaskId === task.id;
  const pTone = progressTone(task.state);

  return (
    <div data-testid={`task-card-${task.id}`} className="flex">
      <Panel className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-ink">{task.title}</h3>
              <Chip tone={stateChipTone(task.state)}>{task.stateLabel}</Chip>
            </div>
            <p className="mt-0.5 text-xs text-ink-muted">{task.subtitle}</p>
          </div>

          {task.canCancel && onCancelTask && (
            <Button
              size="sm"
              variant="secondary"
              title={`Stop ${task.title}`}
              onClick={() => onCancelTask(task.id as CancellableBackgroundTaskId)}
              className="shrink-0"
            >
              <Square aria-hidden="true" className="h-3.5 w-3.5" />
              Cancel
            </Button>
          )}
          {isRunnable && (
            <Button
              size="sm"
              variant="secondary"
              disabled={!task.canRunNow || isBusy}
              title={task.runBlockedReason ?? `Run ${task.title} now`}
              onClick={() => onRunTask(task.id as RunnableBackgroundTaskId)}
              className="shrink-0"
            >
              <Play aria-hidden="true" className="h-3.5 w-3.5" />
              {isBusy ? 'Starting…' : 'Run now'}
            </Button>
          )}
        </div>

        <p className="text-xs font-medium text-ink">{task.summary}</p>

        {task.progress && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-2xs text-ink-muted">
              <span>{task.progress.label}</span>
              {task.progress.mode === 'determinate' &&
                typeof task.progress.current === 'number' &&
                typeof task.progress.total === 'number' &&
                task.progress.total > 0 && (
                  <span className="font-mono">{Math.round((task.progress.current / task.progress.total) * 100)}%</span>
                )}
            </div>
            {task.progress.mode === 'determinate' ? (
              <progress
                className="task-progress"
                data-tone={pTone}
                aria-label={task.progress.label}
                value={task.progress.current ?? 0}
                max={Math.max(1, task.progress.total ?? 1)}
              />
            ) : (
              <progress className="task-progress" data-tone={pTone} aria-label={task.progress.label} />
            )}
          </div>
        )}

        {task.metrics.length > 0 && (
          <dl className="grid grid-cols-2 gap-2 rounded-lg border border-line bg-surface-2/60 p-2.5 sm:grid-cols-4">
            {task.metrics.map(m => (
              <div key={m.label} className="min-w-0">
                <dt className="truncate text-2xs text-ink-muted">{m.label}</dt>
                <dd className={`truncate font-mono text-xs font-semibold ${metricValueClass(m.tone)}`}>{m.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {task.error && (
          <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
            <AlertCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{task.error}</span>
          </div>
        )}

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-2xs text-ink-muted">
          <span>Cadence: {task.cadence}</span>
          <span>Last run: {formatLastRun(task.lastRunAt)}</span>
        </div>
      </Panel>
    </div>
  );
}
