import type { KeywordChangePreview, KeywordChangeTender } from '../../../shared/keywordChangeTypes';
import { Button, Dialog } from '../../ui';

/** True when a preview moves at least one tender (a preview without counts moves nothing). */
export function previewMovesTenders(preview: KeywordChangePreview | null | undefined): boolean {
  return Boolean(preview && ((preview.leaving?.count ?? 0) > 0 || (preview.returning?.count ?? 0) > 0));
}

function TenderList({ heading, list }: { heading: string; list: { count: number; items: KeywordChangeTender[] } }) {
  if (!list || list.count === 0) return null;
  const more = list.count - list.items.length;
  return (
    <div className="space-y-1">
      <div className="text-xs font-semibold text-ink-muted">
        {heading} ({list.count})
      </div>
      <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line px-3 py-2 text-xs">
        {list.items.map(t => (
          <li key={t.id}>
            <span className="font-medium">{t.title}</span>
            {t.organization && <span className="text-ink-muted"> · {t.organization}</span>}
          </li>
        ))}
        {more > 0 && <li className="text-ink-muted">and {more} more</li>}
      </ul>
    </div>
  );
}

/** The tenders a keyword change moves out of and back into the Inbox. */
export function KeywordChangeLists({ preview }: { preview: KeywordChangePreview | null }) {
  if (!previewMovesTenders(preview) || !preview) return null;
  return (
    <div className="space-y-3">
      <TenderList heading="Leaving the Inbox for Filtered out" list={preview.leaving} />
      <TenderList heading="Coming back to the Inbox" list={preview.returning} />
      {preview.keptEngaged > 0 && (
        <p className="text-xs text-ink-muted">
          {preview.keptEngaged} tender{preview.keptEngaged === 1 ? '' : 's'} you opened, bookmarked or tracked stay put.
        </p>
      )}
    </div>
  );
}

/** Asks before saving a keyword change that moves tenders. */
export function KeywordChangeConfirm({
  preview,
  busy,
  onConfirm,
  onCancel
}: {
  preview: KeywordChangePreview | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open={Boolean(preview)}
      onClose={() => {
        if (!busy) onCancel();
      }}
      title="Save these keyword changes?"
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Go back
          </Button>
          <Button variant="primary" onClick={onConfirm} disabled={busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </Button>
        </>
      }
    >
      <p className="mb-3">You can undo this afterwards from Recent changes.</p>
      <KeywordChangeLists preview={preview} />
    </Dialog>
  );
}
