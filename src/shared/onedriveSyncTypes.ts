/** Shared contracts for OneDrive machine-to-machine snapshot sync (Phase 0B). */

export interface SyncManifest {
  machineId: string;
  hostname: string;
  publishedAt: string;
  schemaVersion: number;
  appVersion: string;
  bundleFile: string;
  tenderCount: number;
  activePipelineCount: number;
  vaultCardCount: number;
  /** Whether OneDrive bid folders run on the publishing PC (F-9: they run on one PC only). Absent in old manifests. */
  bidFoldersEnabled?: boolean;
  /** Latest local DB change timestamp at the time this snapshot was pushed (R-2). */
  lastChangedAt?: string | null;
}

/** Small marker file stored beside the single OneDrive snapshot copy (`sync-marker.json`). */
export interface SyncMarker {
  hostname: string;
  pushedAt: string;
  lastChangedAt: string | null;
  sha256: string;
}

export interface OneDriveSyncAutoResult {
  action: 'pulled' | 'pushed' | 'conflict' | 'skipped';
  reason: string;
}

/** Another PC's "the app is open here" note (UP-9). */
export interface OneDriveOpenNote {
  hostname: string;
  openedAt: string;
  seenAt: string;
}

export interface OneDriveSyncStatus {
  available: boolean;
  reason: string | null;
  syncDir: string | null;
  /** True when `syncDir` currently exists on disk (false if not created yet or unavailable). */
  syncDirExists?: boolean;
  machineId: string;
  hostname: string;
  lastPushAt: string | null;
  lastPullAt: string | null;
  autoPushOnScan: boolean;
  localChangesSinceSync: boolean;
  latestLocalWriteAt: string | null;
  remoteManifest: SyncManifest | null;
  updateAvailable: boolean;
  rollbackCount: number;
  /** The latest snapshot comes from another PC and this PC has not pulled it (F-4): a Push would replace it. */
  pushWouldReplaceNewer: boolean;
  /** Host name of another PC whose last snapshot says its OneDrive bid folders are on (F-9), else null. */
  bidFoldersOnOtherPc: string | null;
  /** Another PC that has the app open now, or null (UP-9). */
  otherPcOpen?: OneDriveOpenNote | null;
  /** Marker file beside the OneDrive snapshot (`sync-marker.json`), if present. */
  remoteMarker?: SyncMarker | null;
  /** True when both OneDrive and this PC have unsynced changes (requires operator choice). */
  bothChanged?: boolean;
}

export interface OneDriveSyncPushResult {
  success: true;
  manifest: SyncManifest;
  sizeBytes: number;
  pruned: string[];
  status: OneDriveSyncStatus;
}

export interface OneDriveSyncPullResult {
  success: boolean;
  needsConfirmation: boolean;
  /** Why a confirmation is needed: this PC has unsynced changes, or the snapshot is older than its own last Push. */
  confirmReason?: 'local_changes' | 'older_snapshot';
  manifest: SyncManifest;
  restore?: {
    restoredFrom: string;
    safetyBackup: string;
    vaultFiles: number;
    proposalFiles: number;
  };
  status: OneDriveSyncStatus;
}
