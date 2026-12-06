import { useState } from 'react';
import { Archive, CheckCheck, Trash2 } from 'lucide-react';
import type { Tender } from '../../../shared/types';
import { Button, Dialog, errorMessageOf, useToast } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import type { InboxStatusChange } from './useInboxTriage';

type BulkKind = 'delete' | 'archive' | 'passSeen';
interface BulkResult {
  ok: number;
  failed: number;
  firstError: unknown;
}

async function runBulk(
  targets: Tender[],
  apply: (t: Tender) => Promise<unknown>,
  onSuccess?: (t: Tender) => void
): Promise<BulkResult> {
  let ok = 0;
  let failed = 0;
  let firstError: unknown = null;
  for (const t of targets) {
    try {
      await apply(t);
      ok++;
      onSuccess?.(t);
    } catch (err) {
      failed++;
      firstError ??= err;
    }
  }
  return { ok, failed, firstError };
}

/**
 * Bulk Delete now (hidden closed tenders), Archive expired and Pass all seen (read tenders in the
 * open category). All run only after a
 * confirmation dialog; the affected tenders are captured when the dialog opens so the count
 * the operator confirmed is exactly what gets changed.
 */
export function useInboxBulkActions({
  onStatusChange,
  onDeleted
}: {
  onStatusChange: InboxStatusChange;
  onDeleted: (tenderId: string) => void;
}) {
  const toast = useToast();
  const [deletingClosed, setDeletingClosed] = useState(false);
  const [archivingExpired, setArchivingExpired] = useState(false);
  const [passingSeen, setPassingSeen] = useState(false);
  const [confirmBulk, setConfirmBulk] = useState<{ kind: BulkKind; tenders: Tender[] } | null>(null);

  const reportBulk = (verb: string, baseVerb: string, total: number, result: BulkResult) => {
    const noun = (n: number) => `${n} tender${n === 1 ? '' : 's'}`;
    if (result.failed === 0) {
      toast.success(`${verb} ${noun(result.ok)}`);
    } else if (result.ok === 0) {
      toast.error(`Couldn't ${baseVerb} ${noun(total)}`, errorMessageOf(result.firstError));
    } else {
      toast.error(
        `${verb} ${result.ok} of ${noun(total)}`,
        `${result.failed} failed: ${errorMessageOf(result.firstError)}`
      );
    }
  };

  const deleteHiddenClosed = async (targets: Tender[]) => {
    if (targets.length === 0) return;
    setDeletingClosed(true);
    try {
      const result = await runBulk(
        targets,
        async t => {
          try {
            await apiMutate(`/api/tenders/${t.id}`, 'DELETE');
          } catch (err) {
            console.error(`Failed to delete closed tender ${t.id}:`, err);
            throw err;
          }
        },
        t => onDeleted(t.id)
      );
      reportBulk('Deleted', 'delete', targets.length, result);
    } finally {
      setDeletingClosed(false);
    }
  };

  const passAll = async (targets: Tender[], kind: 'archive' | 'passSeen') => {
    const setBusy = kind === 'archive' ? setArchivingExpired : setPassingSeen;
    if (targets.length === 0) return;
    setBusy(true);
    try {
      const result = await runBulk(targets, t => onStatusChange(t.id, 'Passed', { source: 'bulk' }));
      if (kind === 'archive') reportBulk('Archived', 'archive', targets.length, result);
      else reportBulk('Passed', 'pass', targets.length, result);
    } finally {
      setBusy(false);
    }
  };

  const confirmAndRun = async () => {
    if (!confirmBulk) return;
    const { kind, tenders: targets } = confirmBulk;
    setConfirmBulk(null);
    if (kind === 'delete') await deleteHiddenClosed(targets);
    else await passAll(targets, kind);
  };

  return {
    deletingClosed,
    archivingExpired,
    passingSeen,
    bulkBusy: deletingClosed || archivingExpired || passingSeen,
    confirmBulk,
    requestBulk: (kind: BulkKind, tenders: Tender[]) => setConfirmBulk({ kind, tenders }),
    cancelBulk: () => setConfirmBulk(null),
    confirmAndRun
  };
}

const DIALOG_TITLE: Record<BulkKind, (n: string) => string> = {
  delete: n => `Delete ${n} closed tender${n === '1' ? '' : 's'}?`,
  archive: n => `Archive ${n} expired tender${n === '1' ? '' : 's'}?`,
  passSeen: n => `Pass ${n} tender${n === '1' ? '' : 's'} you have already seen?`
};

/** Confirmation for bulk Delete now / Archive expired / Pass all seen. */
export function BulkConfirmDialog({
  pending,
  onCancel,
  onConfirm
}: {
  pending: { kind: BulkKind; tenders: Tender[] } | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const isDelete = pending?.kind === 'delete';
  const count = pending?.tenders.length ?? 0;
  return (
    <Dialog
      open={Boolean(pending)}
      onClose={onCancel}
      title={DIALOG_TITLE[pending?.kind ?? 'archive'](String(count))}
      subtitle={isDelete ? 'This cannot be undone.' : undefined}
      icon={
        <div
          className={`flex h-10 w-10 items-center justify-center rounded-xl ${
            isDelete ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn'
          }`}
        >
          {isDelete ? (
            <Trash2 className="h-5 w-5" />
          ) : pending?.kind === 'passSeen' ? (
            <CheckCheck className="h-5 w-5" />
          ) : (
            <Archive className="h-5 w-5" />
          )}
        </div>
      }
      footer={
        <>
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={isDelete ? 'danger' : 'primary'} onClick={onConfirm}>
            {isDelete ? 'Delete permanently' : 'Move to Passed'}
          </Button>
        </>
      }
    >
      {isDelete ? (
        <p className="text-ink-muted">
          The closed tenders hidden from this Inbox view, and their saved documents, will be permanently removed from
          this computer. They are added to the suppression list, so future scans will not import them again.
        </p>
      ) : pending?.kind === 'passSeen' ? (
        <p className="text-ink-muted">
          The tenders in this category that you have already opened, and have not bookmarked, will move to{' '}
          <strong className="text-ink">Passed</strong>. Unread tenders stay. You can reopen them from Pipeline → Passed
          and archived.
        </p>
      ) : (
        <p className="text-ink-muted">
          The expired tenders in this Inbox view will move to <strong className="text-ink">Passed</strong>. Their notes
          are kept, but cached documents are cleaned up after a short grace period. You can reopen them from Pipeline →
          Passed and archived.
        </p>
      )}
    </Dialog>
  );
}
