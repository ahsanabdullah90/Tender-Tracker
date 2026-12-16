import type { BackgroundTaskSnapshot } from '../../shared/backgroundTasks.js';
import { getVaultImportJobState } from './vaultImportJob.js';

/** Tasks-screen card for the Firm Vault folder import (F-8): progress, counts and the Cancel button. */
export function buildVaultImportTask(title: string): BackgroundTaskSnapshot {
  const job = getVaultImportJobState();
  const running = job.status === 'running' || job.status === 'cancelling';
  const result = job.result;
  const state = running ? 'running' : job.status === 'error' ? 'error' : 'idle';
  const stateLabel = {
    idle: 'Idle',
    running: 'Importing',
    cancelling: 'Stopping',
    done: 'Done',
    cancelled: 'Cancelled',
    error: 'Failed'
  }[job.status];
  const summary = running
    ? job.status === 'cancelling'
      ? 'Stopping after the current file…'
      : `Importing ${job.processed} of ${job.total} file(s) from ${job.folderPath}`
    : job.status === 'error'
      ? 'The last import failed'
      : result
        ? `${result.cancelled ? 'Cancelled' : 'Finished'}: ${result.importedFiles} imported, ${result.skippedExisting} already there, ${result.extractedCards} card(s) waiting in Review & Confirm${result.remainingFiles > 0 ? `, ${result.remainingFiles} file(s) left for another run` : ''}`
        : 'Start an import from Firm Vault > Import from Folder';
  return {
    id: 'vault_import',
    title,
    subtitle: 'Reads documents from a Firm Vault folder and extracts cards for you to confirm',
    state,
    stateLabel,
    summary,
    cadence: 'On demand (Firm Vault)',
    lastRunAt: job.finishedAt,
    error: job.error,
    progress: running
      ? job.total > 0
        ? {
            mode: 'determinate',
            current: job.processed,
            total: job.total,
            unit: 'files',
            label: `${job.processed} of ${job.total} files`
          }
        : { mode: 'indeterminate', label: 'Looking through the folder…' }
      : null,
    metrics: [
      { label: 'Imported', value: String(job.importedFiles), tone: job.importedFiles > 0 ? 'good' : 'default' },
      { label: 'Cards extracted', value: String(job.extractedCards) },
      { label: 'Failed files', value: String(job.failedFiles), tone: job.failedFiles > 0 ? 'bad' : 'default' }
    ],
    canRunNow: false,
    canCancel: job.status === 'running',
    runBlockedReason: 'Start it from Firm Vault > Import from Folder'
  };
}
