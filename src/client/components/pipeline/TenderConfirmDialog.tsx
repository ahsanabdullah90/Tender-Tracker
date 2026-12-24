import React from 'react';
import { AlertCircle, AlertTriangle, Trash2 } from 'lucide-react';
import { Tender, isInboxTenderStatus, isPostSubmissionStatus, isPreSubmissionStatus } from '../../../shared/types';
import { Button, Dialog } from '../../ui';
import { useResetOnChange } from '../../utils/hooks';
import { asErrorLike } from '../../../shared/errors.js';
import { CLIENT_CANCELLED_REASON } from '../../../shared/triageTypes';
import { DeleteBody, PassBody, TenderSummaryCard, useBidFolderStatus } from './confirmDialogBodies';

export type TenderConfirmKind = 'pass' | 'delete';

export interface TenderConfirmDialogProps {
  /** What the dialog confirms: pass a tender, or delete it permanently. */
  kind: TenderConfirmKind;
  tender: Tender;
  isOpen: boolean;
  onClose: () => void;
  /** Called with the tender id, and the reason when one was given. */
  onConfirm: (tenderId: string, reason?: string) => Promise<void> | void;
}

/**
 * The one confirm dialog for removing a tender: Pass (Inbox and Pipeline) and permanent Delete. They share the tender
 * card, the busy state, the error line and the Cancel / confirm buttons; only the wording, the extra inputs and the
 * confirm rule differ by `kind`. A tracked tender needs a reason to leave the Pipeline either way (EX-1b). Results
 * are recorded in `BidOutcomeDialog.tsx`.
 */
export function TenderConfirmDialog({ kind, tender, isOpen, onClose, onConfirm }: TenderConfirmDialogProps) {
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const isTracked = isPreSubmissionStatus(tender.pipeline_status);
  const firstReasons =
    isTracked && tender.review_reason?.startsWith('corrigendum_cancelled') ? [CLIENT_CANCELLED_REASON] : [];
  const [presets, setPresets] = React.useState<string[]>(firstReasons);
  const [note, setNote] = React.useState('');
  const [deleteReason, setDeleteReason] = React.useState('');
  const [confirmText, setConfirmText] = React.useState('');

  useResetOnChange(`${isOpen}|${tender.id}`, () => {
    setErrorMsg(null);
    setPresets(firstReasons);
    setNote('');
    setDeleteReason('');
    setConfirmText('');
    setIsSubmitting(false);
  });

  const isActiveBid = !isInboxTenderStatus(tender.pipeline_status);
  const folder = useBidFolderStatus(tender.id, isOpen && kind === 'pass' && isActiveBid);
  const isProtectedStage = isPostSubmissionStatus(tender.pipeline_status);
  const trimmedDeleteReason = deleteReason.trim();
  const confirmReady =
    kind === 'pass'
      ? !isTracked || presets.length > 0
      : isProtectedStage
        ? trimmedDeleteReason.length > 0 && confirmText.trim() === 'DELETE'
        : !isTracked || trimmedDeleteReason.length > 0;

  const buildPassReason = (): string | undefined => {
    const parts = [...presets];
    const trimmed = note.trim();
    if (trimmed) parts.push(trimmed);
    return parts.length > 0 ? parts.join(' — ') : undefined;
  };

  const handleConfirm = async () => {
    if (isSubmitting || !confirmReady) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const reason = kind === 'pass' ? buildPassReason() : trimmedDeleteReason || undefined;
      await (reason ? onConfirm(tender.id, reason) : onConfirm(tender.id));
      onClose();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setErrorMsg(err?.message || ERROR_FALLBACK[kind]);
    } finally {
      setIsSubmitting(false);
    }
  };

  const cancelFirst = kind !== 'pass' || isActiveBid;
  const confirmVariant = kind === 'pass' && !isActiveBid ? 'primary' : 'danger';

  return (
    <Dialog
      open={isOpen}
      size={kind === 'pass' ? 'lg' : 'md'}
      onClose={() => {
        if (!isSubmitting) onClose();
      }}
      title={titleFor(kind, isActiveBid)}
      subtitle={subtitleFor(kind, tender, isActiveBid)}
      icon={
        <div
          className={`flex h-10 w-10 items-center justify-center rounded-xl ${
            kind === 'pass' ? 'bg-warn-soft text-warn' : 'bg-danger-soft text-danger'
          }`}
        >
          {kind === 'pass' ? <AlertCircle className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
        </div>
      }
      footer={
        <>
          <Button variant="secondary" autoFocus={cancelFirst} onClick={onClose} disabled={isSubmitting}>
            {cancelLabelFor(kind, isActiveBid)}
          </Button>
          <Button
            variant={confirmVariant}
            autoFocus={!cancelFirst}
            onClick={handleConfirm}
            disabled={isSubmitting || !confirmReady}
            className={kind === 'delete' ? 'gap-1.5' : undefined}
          >
            {kind === 'delete' && <Trash2 className="h-4 w-4" />}
            {isSubmitting ? BUSY_LABEL[kind] : confirmLabelFor(kind, isActiveBid)}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs text-ink-muted">
        <TenderSummaryCard tender={tender} />
        {kind === 'pass' && (
          <PassBody
            tender={tender}
            isActiveBid={isActiveBid}
            reasonNeeded={isTracked}
            folder={folder}
            presets={presets}
            onTogglePreset={preset => setPresets(prev => nextReasons(prev, preset, isTracked))}
            note={note}
            onNote={setNote}
            onSubmit={() => void handleConfirm()}
          />
        )}
        {kind === 'delete' && (
          <DeleteBody
            tender={tender}
            isProtectedStage={isProtectedStage}
            isPreSubmissionTracked={isTracked}
            reason={deleteReason}
            onReason={setDeleteReason}
            confirmText={confirmText}
            onConfirmText={setConfirmText}
          />
        )}
        {errorMsg && (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-danger">
            {errorMsg}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** A dropped bid gets exactly one reason, so reasons can be counted; an Inbox pass may give several. */
function nextReasons(current: string[], picked: string, single: boolean): string[] {
  if (single) return [picked];
  return current.includes(picked) ? current.filter(p => p !== picked) : [...current, picked];
}

const ERROR_FALLBACK: Record<TenderConfirmKind, string> = {
  pass: 'Could not pass tender. Please try again.',
  delete: 'Failed to delete tender.'
};

const BUSY_LABEL: Record<TenderConfirmKind, string> = { pass: 'Passing...', delete: 'Deleting…' };

function titleFor(kind: TenderConfirmKind, isActiveBid: boolean): string {
  if (kind === 'delete') return 'Delete this tender permanently?';
  return isActiveBid ? 'Pass this active bid?' : 'Pass this tender?';
}

function subtitleFor(kind: TenderConfirmKind, tender: Tender, isActiveBid: boolean): string {
  if (kind === 'delete') return 'This action cannot be undone.';
  return isActiveBid
    ? `Currently tracked in ${tender.pipeline_status}`
    : 'Add an optional reason so you remember why this was passed';
}

function cancelLabelFor(kind: TenderConfirmKind, isActiveBid: boolean): string {
  if (kind === 'delete') return 'Cancel';
  return isActiveBid ? 'Keep tracking' : 'Cancel';
}

function confirmLabelFor(kind: TenderConfirmKind, isActiveBid: boolean): string {
  if (kind === 'delete') return 'Delete permanently';
  return isActiveBid ? 'Pass & Remove Files' : 'Pass tender';
}
