import { useState } from 'react';
import { ExternalLink, Eye, FolderOpen, Trash2 } from 'lucide-react';
import type { ProposalDraftDeleteResult, ProposalDraftFileKind } from '../../../shared/bidControlTypes';
import type { ProposalDraft } from '../../../shared/types';
import { asErrorLike } from '../../../shared/errors';
import { Button, Dialog } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { ProposalDraftPreviewDialog } from './ProposalDraftPreviewDialog';

/** The files a draft has, in the order the buttons and the preview show them. */
export function draftFileKinds(draft: ProposalDraft): ProposalDraftFileKind[] {
  const kinds: ProposalDraftFileKind[] = [];
  if (draft.working_docx_path) kinds.push('working');
  if (draft.docx_path) kinds.push('docx');
  if (draft.xlsx_path) kinds.push('xlsx');
  return kinds;
}

interface ProposalDraftActionsProps {
  draft: ProposalDraft;
  /** Called after a draft was deleted, with the sentence to show the operator. */
  onDeleted: (message: string) => void;
}

/** Preview, Open in Word/Excel, Show in folder and Delete for one generated draft (S-2). */
export function ProposalDraftActions({ draft, onDeleted }: ProposalDraftActionsProps) {
  const kinds = draftFileKinds(draft);
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (kinds.length === 0) return null;

  const wordKind: ProposalDraftFileKind | null = kinds.includes('working')
    ? 'working'
    : kinds.includes('docx')
      ? 'docx'
      : null;
  const hasExcel = kinds.includes('xlsx');
  const label = `${draft.title} v${draft.version}`;

  const act = async (action: 'open' | 'reveal', kind?: ProposalDraftFileKind) => {
    setError(null);
    try {
      await apiMutate(`/api/proposals/drafts/${draft.id}/${action}`, 'POST', kind ? { kind } : {});
    } catch (err) {
      setError(asErrorLike(err)?.message || 'Could not do that.');
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiMutate<ProposalDraftDeleteResult>(`/api/proposals/drafts/${draft.id}`, 'DELETE');
      setConfirming(false);
      const oneDrive = res.removedOneDrive.length > 0 ? ` and ${res.removedOneDrive.length} OneDrive copy` : '';
      onDeleted(`Deleted "${label}". Its files${oneDrive} are in the Recycle Bin.`);
    } catch (err) {
      setConfirming(false);
      setError(asErrorLike(err)?.message || 'Could not delete this draft.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setPreviewing(true)}>
        <Eye className="h-3 w-3" /> Preview
      </Button>
      {wordKind && (
        <Button size="sm" variant="secondary" onClick={() => void act('open', wordKind)}>
          <ExternalLink className="h-3 w-3" /> Open in Word
        </Button>
      )}
      {hasExcel && (
        <Button size="sm" variant="secondary" onClick={() => void act('open', 'xlsx')}>
          <ExternalLink className="h-3 w-3" /> Open in Excel
        </Button>
      )}
      <Button size="sm" variant="secondary" onClick={() => void act('reveal')}>
        <FolderOpen className="h-3 w-3" /> Show in folder
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={draft.status === 'submitted'}
        title={draft.status === 'submitted' ? 'Submitted drafts are frozen and cannot be deleted' : undefined}
        onClick={() => setConfirming(true)}
      >
        <Trash2 className="h-3 w-3" /> Delete
      </Button>
      {error && (
        <span role="alert" className="basis-full text-danger">
          {error}
        </span>
      )}
      {previewing && (
        <ProposalDraftPreviewDialog
          draftId={draft.id}
          title={label}
          kinds={kinds}
          onClose={() => setPreviewing(false)}
        />
      )}
      <Dialog
        open={confirming}
        onClose={() => (busy ? undefined : setConfirming(false))}
        title="Delete this draft?"
        subtitle={label}
        icon={<Trash2 className="h-4 w-4" />}
        footer={
          <>
            <Button variant="secondary" autoFocus onClick={() => setConfirming(false)} disabled={busy}>
              Keep it
            </Button>
            <Button variant="danger" onClick={() => void remove()} disabled={busy}>
              Move to Recycle Bin
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink">
          The draft&apos;s Word and Excel files go to the Recycle Bin, including any -WORKING.docx you edited. Unchanged
          copies in the OneDrive bid folder are removed too; a copy you edited there stays. You can bring the files back
          from the Recycle Bin, but the draft itself is removed from the list.
        </p>
      </Dialog>
    </>
  );
}
