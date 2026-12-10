import { useId, useState } from 'react';
import { AlertTriangle, ShieldCheck, Trash2 } from 'lucide-react';
import { Tender, CachedDossier } from '../../../shared/types';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../ui';
import { asList, formatMegabytes } from '../../utils/format';
import { useResetOnChange } from '../../utils/hooks';
import { asErrorLike } from '../../../shared/errors.js';

interface DeleteTenderModalProps {
  tender: Tender;
  isOpen: boolean;
  onClose: () => void;
  onConfirmDelete: (tenderId: string) => Promise<void>;
}

export function DeleteTenderModal({ tender, isOpen, onClose, onConfirmDelete }: DeleteTenderModalProps) {
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const confirmInputId = useId();

  useResetOnChange(`${isOpen}|${tender.id}`, () => {
    setError(null);
    setConfirmText('');
    setIsDeleting(false);
  });

  const dossiers = asList<CachedDossier>(tender.cached_dossiers);
  const totalSizeBytes = dossiers.reduce((acc, d) => acc + (d.sizeBytes || 0), 0);
  const totalSizeMB = formatMegabytes(totalSizeBytes);
  const isProtectedStage = tender.pipeline_status === 'Submitted' || tender.pipeline_status === 'Won';
  const isPreSubmissionTracked =
    tender.pipeline_status === 'Under Review' || tender.pipeline_status === 'Preparing Bid';
  const confirmReady = !isProtectedStage || confirmText.trim() === 'DELETE';

  const handleDelete = async () => {
    if (!confirmReady || isDeleting) return;
    setIsDeleting(true);
    setError(null);
    try {
      await onConfirmDelete(tender.id);
      onClose();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setError(err?.message || 'Failed to delete tender.');
      setIsDeleting(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      title="Delete this tender permanently?"
      subtitle="This action cannot be undone."
      icon={
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-danger-soft text-danger">
          <AlertTriangle className="h-5 w-5" />
        </div>
      }
      footer={
        <>
          <Button variant="secondary" autoFocus onClick={onClose} disabled={isDeleting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={handleDelete} disabled={isDeleting || !confirmReady} className="gap-1.5">
            <Trash2 className="h-4 w-4" />
            {isDeleting ? 'Deleting…' : 'Delete permanently'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs text-ink-muted">
        <div className="rounded-xl border border-line bg-surface-2 p-3">
          <div className="font-semibold text-ink line-clamp-2">{tender.title}</div>
          <div className="mt-1 flex items-center gap-2 text-ink-muted">
            <span>Ref: {tender.reference_no || 'N/A'}</span>
            <span>•</span>
            <span>{tender.portal_name}</span>
          </div>
        </div>

        <p>
          This will permanently remove the tender from your database along with{' '}
          <strong className="font-semibold text-ink">
            {dossiers.length} document(s) ({totalSizeMB} MB)
          </strong>{' '}
          from disk.
        </p>

        {isProtectedStage && (
          <div
            data-testid="protected-bid-delete-guard"
            className="space-y-2 rounded-lg border border-danger/30 bg-danger-soft p-3 text-danger"
          >
            <p className="font-semibold">
              Protected bid ({tender.pipeline_status}): this permanently deletes its saved documents, proposal drafts,
              and frozen submission snapshots from Tender Tracker. Any linked OneDrive folder stays untouched on disk.
            </p>
            <label htmlFor={confirmInputId} className="block font-semibold text-ink">
              Type <span className="font-mono">DELETE</span> to confirm
            </label>
            <input
              id={confirmInputId}
              type="text"
              value={confirmText}
              onChange={e => setConfirmText(e.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              className={FIELD_INPUT_CLASS}
            />
          </div>
        )}

        {isPreSubmissionTracked && (
          <p className="text-ink-muted">
            If this bid has a OneDrive folder, that folder will move to the Windows Recycle Bin.
          </p>
        )}

        <div className="rounded-lg bg-surface-2/60 p-2 text-2xs leading-relaxed text-ink-muted">
          <ShieldCheck aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-3px]" />
          <strong>Scraper suppression guard:</strong> This tender will be recorded in your suppression list and will not
          be re-imported during future automated scans.
        </div>

        {error && <div className="rounded-lg bg-danger-soft p-2.5 text-xs text-danger">{error}</div>}
      </div>
    </Dialog>
  );
}
