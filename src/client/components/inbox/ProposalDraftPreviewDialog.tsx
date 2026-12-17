import { useEffect, useState } from 'react';
import { Eye } from 'lucide-react';
import type { ProposalDraftFileKind, ProposalDraftPreview } from '../../../shared/bidControlTypes';
import { asErrorLike } from '../../../shared/errors';
import { Button, Dialog } from '../../ui';
import { apiJson } from '../../utils/apiClient';

export const DRAFT_FILE_LABELS: Record<ProposalDraftFileKind, string> = {
  working: '-WORKING.docx',
  docx: '.docx',
  xlsx: 'A4 .xlsx'
};

interface ProposalDraftPreviewDialogProps {
  draftId: string;
  title: string;
  /** The files this draft has, in the order the buttons show them. */
  kinds: ProposalDraftFileKind[];
  onClose: () => void;
}

/** Read-only look at a draft's Word text or workbook sheets, loaded from the server by draft id (S-2). */
export function ProposalDraftPreviewDialog({ draftId, title, kinds, onClose }: ProposalDraftPreviewDialogProps) {
  const [kind, setKind] = useState<ProposalDraftFileKind>(kinds[0]);
  const [preview, setPreview] = useState<ProposalDraftPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const chooseKind = (next: ProposalDraftFileKind) => {
    setKind(next);
    setPreview(null);
    setError(null);
  };

  useEffect(() => {
    let cancelled = false;
    apiJson<{ preview: ProposalDraftPreview }>(`/api/proposals/drafts/${draftId}/preview?kind=${kind}`)
      .then(res => {
        if (!cancelled) setPreview(res.preview);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(asErrorLike(err)?.message || 'Could not load the preview.');
      });
    return () => {
      cancelled = true;
    };
  }, [draftId, kind]);

  return (
    <Dialog
      open
      size="xl"
      onClose={onClose}
      title={title}
      subtitle={preview?.filename ?? 'Preview'}
      icon={<Eye className="h-4 w-4" />}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {kinds.length > 1 && (
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="File to preview">
          {kinds.map(k => (
            <Button
              key={k}
              size="sm"
              variant={k === kind ? 'primary' : 'secondary'}
              aria-pressed={k === kind}
              onClick={() => chooseKind(k)}
            >
              {DRAFT_FILE_LABELS[k]}
            </Button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {!error && !preview && <p className="text-sm text-ink-muted">Loading preview…</p>}
      {preview?.format === 'docx' && (
        <div
          data-testid="draft-preview-docx"
          className="max-h-[60vh] overflow-auto text-sm leading-relaxed text-ink [&_h1]:text-lg [&_h1]:font-bold [&_h2]:mt-3 [&_h2]:text-base [&_h2]:font-bold [&_li]:ml-5 [&_li]:list-disc [&_p]:my-1.5 [&_table]:my-2 [&_table]:border-collapse [&_td]:border [&_td]:border-line [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-line [&_th]:px-2 [&_th]:py-1 [&_th]:text-left"
          // The server rebuilds this HTML from a short list of tags with no attributes (sanitizePreviewHtml).
          dangerouslySetInnerHTML={{ __html: preview.html ?? '' }}
        />
      )}
      {preview?.format === 'xlsx' && (
        <div data-testid="draft-preview-xlsx" className="max-h-[60vh] space-y-4 overflow-auto text-xs">
          {(preview.sheets ?? []).map(sheet => (
            <div key={sheet.name}>
              <h3 className="mb-1 text-sm font-bold text-ink">{sheet.name}</h3>
              <table className="border-collapse">
                <tbody>
                  {sheet.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, c) => (
                        <td key={c} className="border border-line px-2 py-1 align-top">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
      {preview?.truncated && (
        <p className="mt-2 text-xs text-ink-muted">Only the first part is shown. Open the file to see all of it.</p>
      )}
    </Dialog>
  );
}
