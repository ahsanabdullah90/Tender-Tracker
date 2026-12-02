/** Delete-portal confirmation dialog with the optional "also remove unreviewed inbox tenders" choice. */
import { useState } from 'react';
import type { PortalHealth } from '../../../../shared/types';
import { asErrorLike } from '../../../../shared/errors.js';
import { Button, Dialog } from '../../../ui';
import { apiMutate } from '../../../utils/apiClient';
import type { SourcesScreenProps } from '../shared';

export interface DeletePortalDialogProps {
  portal: PortalHealth | null;
  onClose: () => void;
  onDeletePortal: SourcesScreenProps['onDeletePortal'];
}

export function DeletePortalDialog({ portal: deleting, onClose, onDeletePortal }: DeletePortalDialogProps) {
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [removeUnreviewedOnDelete, setRemoveUnreviewedOnDelete] = useState(false);
  const [prevPortal, setPrevPortal] = useState(deleting);
  if (deleting !== prevPortal) {
    setPrevPortal(deleting);
    if (deleting) setRemoveUnreviewedOnDelete(false);
  }

  const dismiss = () => {
    onClose();
    setDeleteError(null);
    setRemoveUnreviewedOnDelete(false);
  };

  const confirmDelete = async () => {
    if (!deleting || deletingBusy) return;
    setDeletingBusy(true);
    setDeleteError(null);
    try {
      if (onDeletePortal) {
        const ok = removeUnreviewedOnDelete
          ? await onDeletePortal(deleting.portal_id, { removeUnreviewedTenders: true })
          : await onDeletePortal(deleting.portal_id);
        if (ok === false) {
          throw new Error('Could not delete portal');
        }
      } else if (removeUnreviewedOnDelete) {
        await apiMutate(`/api/portals/${deleting.portal_id}`, 'DELETE', { removeUnreviewedTenders: true });
      } else {
        await apiMutate(`/api/portals/${deleting.portal_id}`, 'DELETE');
      }
      onClose();
      setRemoveUnreviewedOnDelete(false);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setDeleteError(err?.message || 'Could not delete portal');
    } finally {
      setDeletingBusy(false);
    }
  };

  return (
    <Dialog
      open={Boolean(deleting)}
      onClose={() => {
        if (!deletingBusy) dismiss();
      }}
      title="Delete this portal?"
      footer={
        <>
          <Button onClick={dismiss} disabled={deletingBusy}>
            Keep it
          </Button>
          <Button variant="danger" disabled={deletingBusy} onClick={() => void confirmDelete()}>
            {deletingBusy ? 'Deleting…' : 'Delete'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-ink-muted">
          Are you sure you want to remove <span className="font-semibold text-ink">{deleting?.portal_name}</span>? This
          will exclude it from future scans and crawler runs.
        </p>
        {deleteError && (
          <div role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">
            {deleteError}
          </div>
        )}
        <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-xs">
          <input
            type="checkbox"
            checked={removeUnreviewedOnDelete}
            onChange={e => setRemoveUnreviewedOnDelete(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
          />
          <span className="text-ink">
            Also remove unreviewed inbox tenders from this portal
            <span className="mt-0.5 block text-2xs text-ink-muted">
              (Bookmarked tenders and active pipeline bids are always preserved.)
            </span>
          </span>
        </label>
      </div>
    </Dialog>
  );
}
