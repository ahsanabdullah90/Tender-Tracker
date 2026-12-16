export type BackgroundTaskId =
  | 'portal_scan'
  | 'document_queue'
  | 'tender_summaries'
  | 'tender_fit'
  | 'eligibility_check'
  | 'embedding_backfill'
  | 'bid_folders'
  | 'vault_import'
  | 'alerts_background'
  | 'maintenance';

export const RUNNABLE_BACKGROUND_TASK_IDS = [
  'document_queue',
  'tender_summaries',
  'tender_fit',
  'eligibility_check',
  'embedding_backfill',
  'bid_folders',
  'maintenance'
] as const;

/** Tasks the operator can stop from the Tasks screen (the Firm Vault folder import). */
export const CANCELLABLE_BACKGROUND_TASK_IDS = ['vault_import'] as const;

export type CancellableBackgroundTaskId = (typeof CANCELLABLE_BACKGROUND_TASK_IDS)[number];

export type RunnableBackgroundTaskId = (typeof RUNNABLE_BACKGROUND_TASK_IDS)[number];

export type BackgroundTaskState = 'running' | 'queued' | 'idle' | 'paused' | 'disabled' | 'error';

interface BackgroundTaskProgress {
  mode: 'determinate' | 'indeterminate';
  current?: number;
  total?: number;
  unit?: string;
  label: string;
}

export interface BackgroundTaskMetric {
  label: string;
  value: string;
  tone?: 'default' | 'accent' | 'good' | 'warn' | 'bad';
}

export interface BackgroundTaskSnapshot {
  id: BackgroundTaskId;
  title: string;
  subtitle: string;
  state: BackgroundTaskState;
  stateLabel: string;
  summary: string;
  cadence: string;
  lastRunAt: string | null;
  error: string | null;
  progress: BackgroundTaskProgress | null;
  metrics: BackgroundTaskMetric[];
  canRunNow: boolean;
  /** True while the task is running and can be stopped (see CANCELLABLE_BACKGROUND_TASK_IDS). */
  canCancel?: boolean;
  runBlockedReason?: string | null;
}

export interface ActiveDocumentJobView {
  id: string;
  tender_id: string;
  tender_title: string;
  portal_id: string;
  portal_name: string;
  doc_url: string;
  doc_label: string;
  status: 'pending' | 'processing';
  defer_reason: 'vision' | 'auto_brief' | null;
  attempts: number;
  max_attempts: number;
  next_retry_at: string;
  created_at: string;
}

export interface FailedDocumentJobItem {
  id: string;
  tender_id: string;
  tender_title: string;
  portal_id: string;
  portal_name: string;
  doc_url: string;
  doc_label: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  updated_at: string;
}

export interface BackgroundActivityEntry {
  id: string;
  taskId: BackgroundTaskId;
  taskTitle: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
  at: string;
}

export interface BackgroundTasksDashboardSnapshot {
  generatedAt: string;
  summary: {
    runningCount: number;
    queuedItemsCount: number;
    failedJobsCount: number;
    networkStatus: 'online' | 'degraded' | 'offline' | 'unknown';
    heavyTasksAllowed: boolean;
    networkMessage: string;
  };
  tasks: BackgroundTaskSnapshot[];
  activeDocumentJobs: ActiveDocumentJobView[];
  failedDocumentJobs: FailedDocumentJobItem[];
  recentActivity: BackgroundActivityEntry[];
}
