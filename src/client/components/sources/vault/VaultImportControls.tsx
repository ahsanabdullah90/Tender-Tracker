import { FolderInput, Square } from 'lucide-react';
import type { VaultImportPreview } from '../../../../shared/vaultOnboardingTypes';
import { Button, FIELD_INPUT_CLASS } from '../../../ui';
import type { VaultImportController } from './useVaultImport';

function PreviewBox({
  preview,
  busy,
  onStart,
  onDismiss
}: {
  preview: VaultImportPreview;
  busy: boolean;
  onStart: () => void;
  onDismiss: () => void;
}) {
  const nothingNew = preview.willImport === 0;
  return (
    <div
      className="space-y-2 rounded-lg border border-line bg-surface-2/60 p-3 text-xs"
      data-testid="vault-import-preview"
    >
      <p className="text-ink">
        Found {preview.supportedFiles} supported file(s): {preview.newFiles} new, {preview.alreadyImported} already in
        the Vault{preview.unreadable > 0 ? `, ${preview.unreadable} empty or over 25 MB` : ''}.
      </p>
      {nothingNew ? (
        <p className="text-ink-muted">Nothing new to import from this folder.</p>
      ) : (
        <p className="text-ink-muted">
          This run reads the first {preview.willImport} new file(s) ({preview.totalMegabytes} MB; at most{' '}
          {preview.perRunCap} per run
          {preview.remainingAfterRun > 0 ? `, ${preview.remainingAfterRun} more wait for the next run` : ''}).{' '}
          {preview.aiConnected
            ? `Card extraction makes about ${preview.estimatedAiCalls} AI call(s), roughly $${preview.estimatedCostUsd.toFixed(2)} with the small AI model.`
            : 'No AI is connected for card extraction, so documents are stored but no cards are extracted (no AI cost).'}
        </p>
      )}
      <div className="flex gap-2">
        {!nothingNew && (
          <Button size="sm" variant="primary" disabled={busy} onClick={onStart}>
            Start import
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onDismiss}>
          {nothingNew ? 'Close' : 'Not now'}
        </Button>
      </div>
    </div>
  );
}

interface VaultImportControlsProps {
  folderPath: string;
  onFolderPathChange: (value: string) => void;
  placeholder: string;
  companyId: string;
  vaultImport: VaultImportController;
}

/** Folder box, Check folder → cost preview → Start, and the live progress bar with Cancel. */
export function VaultImportControls({
  folderPath,
  onFolderPathChange,
  placeholder,
  companyId,
  vaultImport
}: VaultImportControlsProps) {
  const { job, preview, busy, error, running } = vaultImport;
  return (
    <div className="space-y-3 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          aria-label="Firm Vault OneDrive or local folder path"
          value={folderPath}
          onChange={e => onFolderPathChange(e.target.value)}
          placeholder={placeholder || 'Full folder path, e.g. C:\\Firm Vault'}
          className={`${FIELD_INPUT_CLASS} h-9 min-w-[16rem] flex-1 font-mono text-xs`}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={running || busy !== null}
          onClick={() => void vaultImport.checkFolder(folderPath || placeholder, companyId || undefined)}
        >
          <FolderInput className="h-3.5 w-3.5" />
          {busy === 'preview' ? 'Checking folder…' : 'Import from Folder'}
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}

      {preview && !running && (
        <PreviewBox
          preview={preview}
          busy={busy !== null}
          onStart={() => void vaultImport.start()}
          onDismiss={vaultImport.dismissPreview}
        />
      )}

      {running && job && (
        <div className="space-y-1.5" data-testid="vault-import-progress">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink">
            <span>
              {job.status === 'cancelling'
                ? 'Stopping after the current file…'
                : `Importing ${job.processed} of ${job.total} file(s) — ${job.extractedCards} card(s) so far. You can leave this page; it also shows under Background tasks.`}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={job.status === 'cancelling' || busy === 'cancel'}
              onClick={() => void vaultImport.cancel()}
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              Cancel import
            </Button>
          </div>
          <progress
            className="task-progress"
            aria-label="Firm Vault import progress"
            value={job.processed}
            max={Math.max(1, job.total)}
          />
        </div>
      )}

      {!running && job?.result && (
        <p className="text-xs text-ink-muted" data-testid="vault-bulk-import-summary">
          {job.result.cancelled ? 'Cancelled. ' : ''}Scanned {job.result.scannedFiles} file(s): imported{' '}
          {job.result.importedFiles}, skipped {job.result.skippedExisting} existing, extracted{' '}
          {job.result.extractedCards} card(s) to Review &amp; Confirm
          {job.result.duplicateGroupsFound > 0
            ? ` (${job.result.duplicateGroupsFound} duplicate group(s) flagged)`
            : ''}
          {job.result.failedFiles.length > 0 ? `; ${job.result.failedFiles.length} file(s) failed` : ''}
          {job.result.remainingFiles > 0 ? `; ${job.result.remainingFiles} file(s) left for another run` : ''}.
        </p>
      )}
      {!running && job?.status === 'error' && job.error && (
        <p role="alert" className="text-xs text-danger">
          The import stopped: {job.error}
        </p>
      )}
    </div>
  );
}
