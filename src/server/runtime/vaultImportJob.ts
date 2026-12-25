import type { VaultBulkImportResult, VaultImportJobState } from '../../shared/vaultOnboardingTypes.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';
import { importVaultFolder, previewVaultFolder, VaultImportError } from '../services/vaultBulkImport.js';
import { recordLocalDbChange } from '../db/index.js';

/** One Firm Vault folder import at a time, run in the background so the Vault tab stays usable (F-8). */
const IDLE: VaultImportJobState = {
  status: 'idle',
  folderPath: null,
  companyId: null,
  total: 0,
  processed: 0,
  importedFiles: 0,
  extractedCards: 0,
  failedFiles: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
  result: null
};

let state: VaultImportJobState = { ...IDLE };
let cancelRequested = false;

export function getVaultImportJobState(): VaultImportJobState {
  return { ...state };
}

/** True while a run is going (including while it winds down after Cancel). */
export function isVaultImportRunning(): boolean {
  return state.status === 'running' || state.status === 'cancelling';
}

/** Clears the state between tests. */
export function resetVaultImportJobForTests(): void {
  state = { ...IDLE };
  cancelRequested = false;
}

type FinishOutcome = { level: 'success' | 'warn' | 'error'; message: string };

function describeFinish(result: VaultBulkImportResult): FinishOutcome {
  const summary = `${result.importedFiles} imported, ${result.skippedExisting} already there, ${result.extractedCards} card(s) to Review & Confirm`;
  if (result.cancelled) return { level: 'warn', message: `Firm Vault import cancelled (${summary})` };
  if (result.failedFiles.length > 0) {
    return { level: 'warn', message: `Firm Vault import finished (${summary}, ${result.failedFiles.length} failed)` };
  }
  return { level: 'success', message: `Firm Vault import finished (${summary})` };
}

/**
 * Starts the import in the background and returns at once. The folder and company are checked first (so a bad
 * folder is an immediate error); `onFinish` is told how the run ended, for the Tasks screen activity list.
 */
export function startVaultImportJob(
  params: { folderPath?: string; companyId?: string },
  onFinish?: (outcome: FinishOutcome) => void
): VaultImportJobState {
  if (isVaultImportRunning()) {
    throw new VaultImportError('A Firm Vault import is already running. Cancel it or wait for it to finish.', 409);
  }
  const preview = previewVaultFolder(params); // throws VaultImportError for a bad folder or company
  cancelRequested = false;
  state = {
    ...IDLE,
    status: 'running',
    folderPath: preview.folderPath,
    companyId: preview.companyId,
    total: preview.supportedFiles,
    startedAt: new Date().toISOString()
  };

  void importVaultFolder(
    { folderPath: preview.folderPath, companyId: preview.companyId },
    {
      shouldCancel: () => cancelRequested,
      onStart: total => {
        state = { ...state, total };
      },
      onProgress: p => {
        state = { ...state, ...p };
      }
    }
  )
    .then(result => {
      state = {
        ...state,
        status: result.cancelled ? 'cancelled' : 'done',
        finishedAt: new Date().toISOString(),
        result
      };
      onFinish?.(describeFinish(result));
    })
    .catch(err => {
      const message = asErrorLike(err).message || 'Import failed';
      state = { ...state, status: 'error', finishedAt: new Date().toISOString(), error: message };
      reportIgnoredError('Firm Vault folder import', err);
      onFinish?.({ level: 'error', message: `Firm Vault import failed: ${message}` });
    })
    // Cards added after the request answered are the operator's too: the next close pushes them (UP-9b, U-3).
    .finally(() => {
      try {
        recordLocalDbChange();
      } catch (err) {
        reportIgnoredError('OperatorChange', err);
      }
    });
  return getVaultImportJobState();
}

/** Asks a running import to stop after the file it is on. Returns false when nothing is running. */
export function cancelVaultImportJob(): boolean {
  if (state.status !== 'running') return false;
  cancelRequested = true;
  state = { ...state, status: 'cancelling' };
  return true;
}
