import type { DesktopAlertSummary } from './desktopAlerts.js';

/** Portal, scan, document queue, network and session log shapes. Re-exported by `types.ts`. */

export type ScraperErrorCode =
  | 'TIMEOUT'
  | 'TLS_ERROR'
  | 'WAF_BLOCKED'
  | 'CLOUDFLARE_HITL'
  | 'LOGIN_REQUIRED'
  | 'HTTP_4XX_5XX'
  | 'PARSE_EMPTY'
  | 'NETWORK_UNREACHABLE';

export type ScanDepth = 'quick' | 'deep';

export interface PortalHealth {
  portal_id: string;
  portal_name: string;
  category: 'Regulatory' | 'Federal/Regional' | 'Tech & Skills' | 'Multilateral' | 'Aggregator' | string;
  tier: 'playwright' | 'http';
  base_url: string;
  tenders_url: string;
  login_url?: string;
  auth_username?: string;
  has_credentials?: boolean;
  session_cookies?: string;
  status: 'online' | 'scanning' | 'hitl_required' | 'selector_broken' | 'error';
  last_scan_at: string | null;
  last_items_found: number;
  consecutive_zero_yields: number;
  last_error_message: string | null;
  last_error_code?: ScraperErrorCode | null;
  access_mode?: 'public' | 'login_required' | 'cloudflare' | 'offline_broken' | string;
  verified_status?: string;
  last_success_at?: string | null;
  pages_scanned?: number;
  /** Listing pages holding open tenders, when the portal shows it; more than pages_scanned = incomplete scan. */
  pages_available?: number | null;
  /** Operator override: warn Quiet after this many days without a new listing (null = learned). */
  quiet_after_days?: number | null;
  is_builtin?: boolean;
}

export interface DocumentQueueStatus {
  isFetching: boolean;
  readyPending: number;
  readyTenders?: number;
  awaitingScopePending: number;
  awaitingScopeTenders?: number;
  totalPending: number;
  processing?: number;
  processingTenders?: number;
  activeTenderIds?: string[];
  completedInRun: number;
  lastUpdatedAt?: string | null;
}

export interface ScanStatus {
  isScanning: boolean;
  currentPortal: string | null;
  activePortals?: string[];
  scanDepth?: ScanDepth;
  progressPercent: number;
  completedPortals: number;
  totalPortals: number;
  newTendersFound: number;
  corrigendaFound: number;
  lastScanTimestamp: string | null;
  lastFullScanTimestamp?: string | null;
  /** Documents moved to the background queue because the scan's time budget was spent. */
  documentsDeferred?: number;
  /** Scanned documents waiting for Gemini Vision because the scan's Vision budget was spent. */
  visionDeferred?: number;
  /** Tenders held without immediate track match, pending document download/analysis (docs/15 F2). */
  heldForScope?: number;
  /** Explains why a requested scan was paused/deferred (e.g. offline or slow network). */
  pausedReason?: string | null;
  /** Live status of the background document download queue. */
  docQueue?: DocumentQueueStatus;
  /** Scan-completion alert summary for Windows tray toasts (Upgrade 4.3). */
  alerts?: DesktopAlertSummary;
}

export interface SessionLogMeta {
  filename: string;
  createdAt: string;
  sizeBytes: number;
  isCurrent: boolean;
  lineCount?: number;
  errorCount?: number;
  warnCount?: number;
}

export type NetworkState = 'online' | 'degraded' | 'offline';

export interface NetworkStatus {
  state: NetworkState;
  latencyMs: number | null;
  checkedAt: string | null;
  reason: string | null;
  heavyTasksPaused: boolean;
  deferredHeavyTasks: {
    deepScanPending: boolean;
    pendingDocumentJobs: number;
  };
}
