import { useState } from 'react';
import type { KeywordChangePreview, KeywordChangeRequest } from '../../../shared/keywordChangeTypes';
import { apiJson } from '../../utils/apiClient';
import { Button, Dialog, errorMessageOf } from '../../ui';
import { KeywordChangeLists, previewMovesTenders } from './KeywordChangeConfirm';
import { TokenInput, withDraft } from './TokenInput';

/**
 * The shared common ignore list (MATCH-9): goods and routine purchases kept once and switched on
 * per group. Loaded when opened; a save that moves tenders shows them first.
 */
export function CommonIgnoreList({
  onPreview,
  onApply
}: {
  onPreview: (changes: KeywordChangeRequest[]) => Promise<KeywordChangePreview | null>;
  onApply: (changes: KeywordChangeRequest[]) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState<string[] | null>(null);
  const [draft, setDraft] = useState('');
  const [preview, setPreview] = useState<KeywordChangePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openDialog = async () => {
    setOpen(true);
    setWords(null);
    setDraft('');
    setPreview(null);
    setError(null);
    try {
      setWords((await apiJson<{ words: string[] }>('/api/tracks/common-ignore')).words);
    } catch (err) {
      setError(errorMessageOf(err));
    }
  };

  const save = async () => {
    if (!words || busy) return;
    const changes: KeywordChangeRequest[] = [{ type: 'common_ignore', words: withDraft(words, draft) }];
    setBusy(true);
    setError(null);
    try {
      if (!preview) {
        const next = await onPreview(changes);
        if (next && previewMovesTenders(next)) {
          setPreview(next);
          return;
        }
      }
      await onApply(changes);
      setOpen(false);
    } catch (err) {
      setError(errorMessageOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void openDialog()}
        className="cursor-pointer rounded-md px-1 text-xs font-semibold text-accent hover:underline"
      >
        Common ignore list
      </button>
      <Dialog
        open={open}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
        title="Common ignore list"
        footer={
          <>
            <Button onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={busy || !words}>
              {busy ? 'Saving…' : preview ? 'Save changes' : 'Save'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {error && (
            <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
              {error}
            </div>
          )}
          {words === null && !error && <p className="text-xs text-ink-muted">Loading…</p>}
          {words && (
            <TokenInput
              label="Ignore in every group that uses this list"
              hint="Checked against the tender title only. Starred words in a group still win."
              values={words}
              onChange={next => {
                setWords(next);
                setPreview(null);
              }}
              draft={draft}
              onDraftChange={next => {
                setDraft(next);
                setPreview(null);
              }}
            />
          )}
          <KeywordChangeLists preview={preview} />
        </div>
      </Dialog>
    </>
  );
}
