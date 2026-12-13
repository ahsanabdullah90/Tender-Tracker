import type { AiProcessingWindow, AiProcessingWindowMode } from './aiSchedule';
import type { AiConnectionsMap, AiToolRoutingMap } from './aiTools';
import type { AiUsageSummary } from './aiUsageTypes';
import type { TenderFitStatus } from './tenderFit';
import type { PriorityModelStatus } from './priorityModel';
import type { DigestSummary, SessionLogMeta } from './types';

/** Response shapes of `GET /api/storage` and `GET /api/backups` (Settings page). */
export type DigestAlertCounts = Pick<
  DigestSummary,
  'closingSoonCount' | 'unacknowledgedCorrigendaCount' | 'newMatchesLast24hCount'
>;

interface FailedDocumentJobEntry {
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

/** What keeps a backup: Daily, Weekly or Monthly rotation, a Safety copy (`safety/` folder), or Older (loose `.db`). */
export type BackupKind = 'daily' | 'weekly' | 'monthly' | 'safety' | 'older';

export interface BackupEntry {
  name: string;
  created_at: string;
  size_bytes: number;
  kind?: BackupKind;
}

/** `backup_status` in `GET /api/storage`: the weekly OneDrive copy and the monthly database tidy-up. */
export interface BackupStatus {
  offsite: {
    lastCopyAt: string | null;
    lastCopyFile: string | null;
    outcome: 'copied' | 'skipped' | 'failed' | null;
    reason: string | null;
  };
  lastVacuumAt: string | null;
}

export interface StorageSummary {
  /** Weekly OneDrive backup copy and monthly database tidy-up (see BackupStatus). */
  backup_status?: BackupStatus;
  total_bytes: number;
  passed_bytes: number;
  passed_tenders: number;
  tenders_with_documents: number;
  awaiting_scope_count?: number;
  usd_to_pkr_rate?: number;
  toast_alerts?: { enabled: boolean; minMatchScore: number };
  /** Claude Vision OCR fallback (Claude connection); `available` is false in cooldown. */
  claude_vision?: { configured: boolean; available: boolean };
  /** OpenAI-compatible Vision OCR (e.g., DeepSeek Flash, MiMo) for images and rasterized PDFs. */
  openai_vision?: { configured: boolean; available: boolean; model?: string };
  /** One entry per AI connection (DeepSeek, Claude, Gemini, OpenAI-compatible), masked keys only. */
  ai_connections?: AiConnectionsMap;
  /** The AI tender fit check: line-of-work text, budget and status. */
  ai_fit?: TenderFitStatus;
  /** Per-feature engine and model choices ("Which AI each feature uses"). */
  ai_tool_models?: AiToolRoutingMap;
  session_logs?: SessionLogMeta[];
  failed_doc_jobs?: FailedDocumentJobEntry[];
  retention?: {
    enabled: boolean;
    graceDays: number;
    passedRetentionDays: number;
    pendingSlimCount: number;
    expiredUnreviewedCount: number;
    pendingExpiredWatchingCount?: number;
    agedOutPassedCount: number;
    pendingPurgesCount?: number;
    awaitingScopeCount?: number;
  };
  ingest_budgets?: {
    upfrontTimeBudgetSec: number;
    maxFileMb: number;
    visionCallsPerScan: number;
    visionCallsPerDay: number;
    dailyVisionUsed: number;
    aiTextCallsPerDay?: number;
    dailyAiTextUsed?: number;
    /** AI keyword suggestions in the Keywords tab (engine set in Which AI each feature uses). */
    keywordAssistEnabled?: boolean;
    keywordCallsPerDay?: number;
    dailyKeywordUsed?: number;
    dailySpendCapUsd?: number;
    dailySpendUsd?: number;
    offPeakBatchOnly?: boolean;
    isOffPeakNow?: boolean;
    autoPrepareOnTrack?: boolean;
    processingWindowMode?: AiProcessingWindowMode;
    processingWindows?: AiProcessingWindow[];
    isProcessingWindowOpen?: boolean;
    nextProcessingWindowLabel?: string | null;
  };
  ai_usage?: AiUsageSummary;
  priority_model?: PriorityModelStatus;
  digest?: {
    settings: {
      enabled: boolean;
      webhookUrl: string;
      withinHours: number;
      lastSentDatePkt: string | null;
      smtp?: {
        enabled: boolean;
        host: string;
        port: number;
        secure: boolean;
        user: string;
        hasPassword: boolean;
        from: string;
        to: string;
      };
    };
    summary: DigestAlertCounts;
  };
}
