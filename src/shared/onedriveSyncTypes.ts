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
}

export interface OneDriveSyncStatus {
  available: boolean;
  reason: string | null;
  syncDir: string | null;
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
  manifest: SyncManifest;
  restore?: {
    restoredFrom: string;
    safetyBackup: string;
    vaultFiles: number;
    proposalFiles: number;
  };
  status: OneDriveSyncStatus;
}
