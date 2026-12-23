/** Firm Vault approved text library (S4): reusable proposal wording the drafting uses first, once approved. */
import { useCallback, useEffect, useState } from 'react';
import { BookOpenCheck, Check, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import type { ContentBlock } from '../../../../../shared/contentBlocks';
import { CONTENT_BLOCK_SECTION_LABELS } from '../../../../../shared/contentBlocks';
import { asErrorLike } from '../../../../../shared/errors';
import { Button, Chip, FIELD_INPUT_CLASS, Panel } from '../../../../ui';
import { apiJson, apiMutate } from '../../../../utils/apiClient';
import { BlockFormDialog, emptyBlockForm, type BlockFormState } from './BlockFormDialog';

const APPROVER_KEY = 'tender-tracker.approver';

function rememberedApprover(): string {
  try {
    return window.localStorage.getItem(APPROVER_KEY) || 'Operator';
  } catch {
    return 'Operator'; // storage can be unavailable (private mode)
  }
}

const iconButton =
  'inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink disabled:opacity-50';

export function ContentBlocksPanel() {
  const [blocks, setBlocks] = useState<ContentBlock[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [approver, setApprover] = useState(rememberedApprover);
  const [target, setTarget] = useState<{ mode: 'add' | 'edit'; id?: string } | null>(null);
  const [form, setForm] = useState<BlockFormState>(emptyBlockForm());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [reloadTick, setReloadTick] = useState(0);
  const load = useCallback(() => setReloadTick(n => n + 1), []);

  useEffect(() => {
    let live = true;
    apiJson<{ blocks: ContentBlock[] }>('/api/vault/blocks')
      .then(data => {
        if (live) setBlocks(Array.isArray(data?.blocks) ? data.blocks : []);
      })
      .catch(() => {
        if (live) setMessage('Could not load the approved text library.');
      });
    return () => {
      live = false;
    };
  }, [reloadTick]);

  const open = (next: { mode: 'add' | 'edit'; id?: string }, state: BlockFormState) => {
    setFormError(null);
    setForm(state);
    setTarget(next);
  };

  const save = async () => {
    if (!target) return;
    setSaving(true);
    const body = {
      title: form.title,
      body: form.body,
      section_type: form.section_type,
      sector: form.sector || null,
      buyer: form.buyer || null
    };
    try {
      if (target.mode === 'edit' && target.id) await apiMutate(`/api/vault/blocks/${target.id}`, 'PUT', body);
      else await apiMutate('/api/vault/blocks', 'POST', body);
      setTarget(null);
      setMessage(target.mode === 'edit' ? 'Text updated. Approve it again before it is reused.' : 'Text saved.');
      load();
    } catch (err) {
      setFormError(asErrorLike(err)?.message || 'Could not save the text.');
    } finally {
      setSaving(false);
    }
  };

  const act = async (block: ContentBlock, action: 'approve' | 'withdraw' | 'delete') => {
    setBusyId(block.id);
    try {
      if (action === 'approve') {
        const who = approver.trim() || 'Operator';
        await apiMutate(`/api/vault/blocks/${block.id}/approve`, 'POST', { approved_by: who });
        try {
          window.localStorage.setItem(APPROVER_KEY, who);
        } catch {
          /* storage can be unavailable; the name is just not remembered */
        }
      } else if (action === 'withdraw') {
        await apiMutate(`/api/vault/blocks/${block.id}/withdraw`, 'POST');
      } else {
        await apiMutate(`/api/vault/blocks/${block.id}`, 'DELETE');
      }
      load();
    } catch (err) {
      setMessage(asErrorLike(err)?.message || 'That did not work.');
    } finally {
      setBusyId(null);
    }
  };

  const approved = blocks.filter(b => b.approved_at).length;

  return (
    <Panel className="p-4 space-y-3" aria-label="Approved text library">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookOpenCheck className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-bold">Approved text library</h2>
          <Chip>{approved} approved</Chip>
        </div>
        <Button size="sm" onClick={() => open({ mode: 'add' }, emptyBlockForm())}>
          <Plus className="h-3.5 w-3.5" />
          Add text
        </Button>
      </div>
      <p className="text-xs text-ink-muted">
        Wording you have read and approved. Proposal drafting uses it first and tells you which blocks it reused. Text
        saved with Promote to Vault starts here unapproved.
      </p>
      <label className="flex items-center gap-2 text-xs">
        <span className="font-semibold">Approving as</span>
        <input
          aria-label="Approving as"
          value={approver}
          onChange={e => setApprover(e.target.value)}
          className={`${FIELD_INPUT_CLASS} max-w-48`}
        />
      </label>
      {message && (
        <p role="status" className="text-xs font-semibold text-accent">
          {message}
        </p>
      )}

      {blocks.length === 0 ? (
        <p className="text-xs text-ink-muted">
          No text yet. Add a firm background or a methodology you are happy to reuse, or promote a section of a winning
          proposal from Proposal Studio.
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {blocks.map(b => (
            <li key={b.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-xs">
              <div className="min-w-0 space-y-1">
                <div className="truncate font-semibold">{b.title}</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Chip>{CONTENT_BLOCK_SECTION_LABELS[b.section_type]}</Chip>
                  {b.sector && <Chip>{b.sector}</Chip>}
                  {b.buyer && <Chip>Buyer: {b.buyer}</Chip>}
                  {b.approved_at ? (
                    <Chip tone="ok">Approved by {b.approved_by}</Chip>
                  ) : (
                    <Chip tone="warn">Needs approval</Chip>
                  )}
                  <Chip>{b.use_count > 0 ? `Reused ${b.use_count}×` : 'Not reused yet'}</Chip>
                </div>
                <p className="line-clamp-2 text-ink-muted">{b.body}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {b.approved_at ? (
                  <button
                    type="button"
                    aria-label={`Withdraw approval of ${b.title}`}
                    disabled={busyId === b.id}
                    onClick={() => void act(b, 'withdraw')}
                    className={iconButton}
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={`Approve ${b.title}`}
                    disabled={busyId === b.id}
                    onClick={() => void act(b, 'approve')}
                    className={`${iconButton} hover:text-ok`}
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Edit ${b.title}`}
                  onClick={() =>
                    open(
                      { mode: 'edit', id: b.id },
                      {
                        title: b.title,
                        body: b.body,
                        section_type: b.section_type,
                        sector: b.sector ?? '',
                        buyer: b.buyer ?? ''
                      }
                    )
                  }
                  className={iconButton}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${b.title}`}
                  disabled={busyId === b.id}
                  onClick={() => void act(b, 'delete')}
                  className={`${iconButton} hover:text-danger`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <BlockFormDialog
        open={target !== null}
        mode={target?.mode ?? 'add'}
        saving={saving}
        error={formError}
        form={form}
        onChange={setForm}
        onCancel={() => setTarget(null)}
        onSave={() => void save()}
      />
    </Panel>
  );
}
