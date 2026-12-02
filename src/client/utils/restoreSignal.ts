/*
  After a backup restore the server sends a `data_restored` event to every open tab
  (and the desktop window) so they can offer a reload. The tab that ran the restore
  already shows its own notice, so it marks the restore here and skips the event.
*/

const LOCAL_RESTORE_WINDOW_MS = 60_000;
let lastLocalRestoreAt = Number.NEGATIVE_INFINITY;

/** Called by the restore dialog just before it asks the server to restore. */
export function markLocalRestore(now: number = Date.now()): void {
  lastLocalRestoreAt = now;
}

/** True when this tab started a restore in the last minute. */
export function restoredInThisTab(now: number = Date.now()): boolean {
  return now - lastLocalRestoreAt < LOCAL_RESTORE_WINDOW_MS;
}

/** Test helper: forget any local restore. */
export function resetLocalRestore(): void {
  lastLocalRestoreAt = Number.NEGATIVE_INFINITY;
}
