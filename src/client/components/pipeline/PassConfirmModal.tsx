import React from 'react';
import { AlertCircle } from 'lucide-react';
import { Tender, CachedDossier } from '../../../shared/types';
import { Button, Dialog } from '../../ui';
import { asList } from '../../utils/format';
import { useResetOnChange } from '../../utils/hooks';
import { asErrorLike } from '../../../shared/errors.js';

interface PassConfirmModalProps {
  tender: Tender;
  isOpen: boolean;
  onClose: () => void;
  onConfirmPass: (tenderId: string) => Promise<void>;
}

export function PassConfirmModal({ tender, isOpen, onClose, onConfirmPass }: PassConfirmModalProps) {
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  useResetOnChange(`${isOpen}|${tender.id}`, () => setErrorMsg(null));

  const dossiers = asList<CachedDossier>(tender.cached_dossiers);
  const hasNotes = Boolean(tender.status_notes && tender.status_notes.trim());

  const handleConfirm = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      await onConfirmPass(tender.id);
      onClose();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setErrorMsg(err?.message || 'Could not pass tender. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onClose={() => {
        if (!isSubmitting) onClose();
      }}
      title="Pass this active bid?"
      subtitle={`Currently tracked in ${tender.pipeline_status}`}
      icon={
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-warn-soft text-warn">
          <AlertCircle className="h-5 w-5" />
        </div>
      }
      footer={
        <>
          <Button variant="secondary" autoFocus onClick={onClose} disabled={isSubmitting}>
            Keep tracking
          </Button>
          <Button variant="danger" onClick={handleConfirm} disabled={isSubmitting}>
            {isSubmitting ? 'Passing...' : 'Pass & Remove Files'}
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
          This tender has <strong className="font-semibold text-ink">{dossiers.length} cached file(s)</strong>
          {hasNotes ? ' and operator notes (preserved)' : ''}.
        </p>
        <p className="font-medium text-warn">
          Passing will archive this tender into the Passed list, slim its record, and delete its cached files after 2
          minutes. Operator notes and metadata are preserved.
        </p>
        <p data-testid="pass-onedrive-note">
          If this bid has a OneDrive folder, the whole folder, including files you added, moves to the Recycle Bin.
          Anyone you shared it with loses it too.
        </p>
        {errorMsg && (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-danger">
            {errorMsg}
          </div>
        )}
      </div>
    </Dialog>
  );
}
