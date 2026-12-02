import React from 'react';
import { CircleX } from 'lucide-react';
import { Tender } from '../../../shared/types';
import { Button, Dialog } from '../../ui';
import { asErrorLike } from '../../../shared/errors.js';

interface LostConfirmModalProps {
  tender: Tender;
  isOpen: boolean;
  onClose: () => void;
  onConfirmLost: (tenderId: string) => Promise<void>;
}

/**
 * Confirms recording a bid as Lost (submitted, not awarded). Unlike Pass, nothing is slimmed or
 * deleted: a lost bid is kept as history with its files and notes, just like a won one.
 */
export function LostConfirmModal({ tender, isOpen, onClose, onConfirmLost }: LostConfirmModalProps) {
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  // The parent mounts this dialog per target, so the error resets with each new tender.
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const handleConfirm = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      await onConfirmLost(tender.id);
      onClose();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setErrorMsg(err?.message || 'Could not mark the tender as lost. Please try again.');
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
      title="Mark this bid as lost?"
      subtitle={`Currently in ${tender.pipeline_status}`}
      icon={
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-danger-soft text-danger">
          <CircleX className="h-5 w-5" />
        </div>
      }
      footer={
        <>
          <Button variant="secondary" autoFocus onClick={onClose} disabled={isSubmitting}>
            Keep as is
          </Button>
          <Button variant="danger" onClick={handleConfirm} disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Mark as lost'}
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
          Use this when you submitted a bid and it was not awarded to you. The tender moves to Outcome and counts
          towards your win rate. Its files and notes are kept.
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
