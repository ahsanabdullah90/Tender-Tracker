import { useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import type { DomainTrack } from '../../../shared/types';
import { Button, Dialog, EmptyState, FIELD_INPUT_CLASS, Panel } from '../../ui';
import { Field, SourcesScreenProps } from './shared';
import { TokenInput, addWords, withDraft } from './TokenInput';
import { KeywordSuggestions } from './KeywordSuggestions';
import { DomainStarter } from './DomainStarter';
import { asErrorLike } from '../../../shared/errors.js';
import { keywordRoot } from '../../../shared/keywordUtils';
import type { KeywordChangePreview, KeywordGroupInput } from '../../../shared/keywordChangeTypes';
import { KeywordChangeConfirm, KeywordChangeLists, previewMovesTenders } from './KeywordChangeConfirm';
import { KeywordHistory } from './KeywordHistory';
import { ExclusionRulesPanel } from './ExclusionRulesPanel';
import { KeywordGroupRow, groupWords } from './KeywordGroupRow';
import { GroupRuleFields, VariantHint, emptyRuleState, type GroupRuleState } from './GroupRuleFields';
import { CommonIgnoreList } from './CommonIgnoreList';
import { KeywordHealthNotice } from './KeywordHealthNotice';

export { KEYWORD_PREVIEW_COUNT } from './KeywordGroupRow';

interface EditState {
  id?: string;
  name: string;
  positive: string[];
  negative: string[];
  positiveDraft: string;
  negativeDraft: string;
  rules: GroupRuleState;
}

/** A stored group as a save request with its current rule lists and switch. */
const groupInput = (t: DomainTrack): KeywordGroupInput => ({
  id: t.id,
  name: t.name,
  positive_keywords: t.positive_keywords,
  negative_keywords: t.negative_keywords,
  buyer_keywords: t.buyer_keywords ?? [],
  required_keywords: t.required_keywords ?? [],
  always_keep_keywords: t.always_keep_keywords ?? [],
  use_common_ignore: t.use_common_ignore ? 1 : 0,
  is_active: t.is_active ? 1 : 0
});

export function KeywordsTab({
  tracks,
  onSaveTrack,
  onDeleteTrack,
  onPreviewTrackChange,
  onApplyKeywordChanges,
  onUndoKeywordChange,
  showHealth
}: Pick<
  SourcesScreenProps,
  'tracks' | 'onSaveTrack' | 'onDeleteTrack' | 'onPreviewTrackChange' | 'onApplyKeywordChanges' | 'onUndoKeywordChange'
> & {
  /** Load and show the keyword health warnings (MATCH-11). */
  showHealth?: boolean;
}) {
  const [editing, setEditing] = useState<EditState | null>(null);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState<DomainTrack | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  // A save that moves tenders waits here for the operator to confirm it.
  const [pending, setPending] = useState<{ track: KeywordGroupInput; preview: KeywordChangePreview } | null>(null);
  // What deleting the group in the Delete dialog would move, keyed by group so a late answer is ignored.
  const [deletePreview, setDeletePreview] = useState<{ id: string; preview: KeywordChangePreview | null } | null>(null);

  const askDelete = (t: DomainTrack) => {
    setDialogError(null);
    setDeleting(t);
    setDeletePreview(null);
    if (!onPreviewTrackChange) return;
    void onPreviewTrackChange([{ type: 'delete', id: t.id }]).then(preview => setDeletePreview({ id: t.id, preview }));
  };

  const commitSave = async (track: KeywordGroupInput) => {
    setSaving(true);
    setDialogError(null);
    try {
      await Promise.resolve(onSaveTrack(track));
      setEditing(null);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setDialogError(err?.message || 'Could not save domain track.');
    } finally {
      setSaving(false);
      setPending(null);
    }
  };

  const save = async () => {
    if (!editing || !editing.name.trim() || saving) return;
    const trimmedName = editing.name.trim();
    const conflict = tracks.find(t => t.id !== editing.id && t.name.trim().toLowerCase() === trimmedName.toLowerCase());
    if (conflict) {
      setDialogError(`A domain named "${conflict.name}" already exists.`);
      return;
    }
    const { lists, drafts, useCommonIgnore } = editing.rules;
    await requestSave({
      id: editing.id,
      name: trimmedName,
      positive_keywords: withDraft(editing.positive, editing.positiveDraft),
      negative_keywords: withDraft(editing.negative, editing.negativeDraft),
      always_keep_keywords: withDraft(lists.always_keep_keywords, drafts.always_keep_keywords),
      required_keywords: withDraft(lists.required_keywords, drafts.required_keywords),
      buyer_keywords: withDraft(lists.buyer_keywords, drafts.buyer_keywords),
      use_common_ignore: useCommonIgnore ? 1 : 0
    });
  };

  /** Saves a group, first asking when the change would move tenders. */
  const requestSave = async (track: KeywordGroupInput) => {
    if (onPreviewTrackChange) {
      setSaving(true);
      const preview = await onPreviewTrackChange([{ type: 'save', track }]);
      setSaving(false);
      if (preview && previewMovesTenders(preview)) {
        setPending({ track, preview });
        return;
      }
    }
    await commitSave(track);
  };

  const q = query.trim().toLowerCase();
  const visibleTracks = useMemo(
    () =>
      q
        ? tracks.filter(t => t.name.toLowerCase().includes(q) || groupWords(t).some(k => k.toLowerCase().includes(q)))
        : tracks,
    [tracks, q]
  );

  const effectivePositive = editing ? withDraft(editing.positive, editing.positiveDraft) : [];
  const effectiveNegative = editing ? withDraft(editing.negative, editing.negativeDraft) : [];
  const negativeRoots = new Set(effectiveNegative.map(keywordRoot));
  const overlappingWords = effectivePositive.filter(w => negativeRoots.has(keywordRoot(w)));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="max-w-xl text-ink-muted">
          A tender is tagged with a domain when its title, description or documents contain one of the domain's words,
          or its buyer is on the Buyers list. An Ignore word in the title rules it out, unless a starred word matched.
        </p>
        <Button
          variant="primary"
          onClick={() => {
            setDialogError(null);
            setEditing({
              name: '',
              positive: [],
              negative: [],
              positiveDraft: '',
              negativeDraft: '',
              rules: emptyRuleState()
            });
          }}
        >
          <Plus className="h-4 w-4" /> Add domain
        </Button>
      </div>

      {showHealth && <KeywordHealthNotice refreshKey={tracks} />}

      {onPreviewTrackChange && onApplyKeywordChanges && (
        <CommonIgnoreList onPreview={onPreviewTrackChange} onApply={onApplyKeywordChanges} />
      )}
      {onUndoKeywordChange && <KeywordHistory onUndo={onUndoKeywordChange} />}
      <ExclusionRulesPanel />

      {dialogError && !editing && !deleting && (
        <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
          {dialogError}
        </div>
      )}

      {tracks.length > 0 && (
        <label className="relative block w-full sm:w-80">
          <span className="sr-only">Search domains and words</span>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
          />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search domains and words"
            className={`${FIELD_INPUT_CLASS} pl-9`}
          />
        </label>
      )}

      {tracks.length === 0 ? (
        <Panel>
          <EmptyState title="No domains yet" body="Add a domain to start tagging tenders." />
        </Panel>
      ) : visibleTracks.length === 0 ? (
        <Panel>
          <EmptyState title="No domains or words match your search" body="Try a shorter or different word." />
        </Panel>
      ) : (
        <Panel>
          {visibleTracks.map(t => (
            <KeywordGroupRow
              key={t.id}
              track={t}
              query={q}
              expanded={expanded.has(t.id)}
              onToggleExpanded={() =>
                setExpanded(prev => {
                  const next = new Set(prev);
                  if (next.has(t.id)) next.delete(t.id);
                  else next.add(t.id);
                  return next;
                })
              }
              onEdit={() => {
                setDialogError(null);
                setEditing({
                  id: t.id,
                  name: t.name,
                  positive: [...t.positive_keywords],
                  negative: [...t.negative_keywords],
                  positiveDraft: '',
                  negativeDraft: '',
                  rules: {
                    ...emptyRuleState(),
                    lists: {
                      always_keep_keywords: [...(t.always_keep_keywords ?? [])],
                      required_keywords: [...(t.required_keywords ?? [])],
                      buyer_keywords: [...(t.buyer_keywords ?? [])]
                    },
                    useCommonIgnore: Boolean(t.use_common_ignore)
                  }
                });
              }}
              onDelete={() => askDelete(t)}
              onToggleActive={
                onPreviewTrackChange
                  ? () => {
                      setDialogError(null);
                      void requestSave({ ...groupInput(t), is_active: t.is_active ? 0 : 1 });
                    }
                  : undefined
              }
            />
          ))}
        </Panel>
      )}
      <Dialog
        open={Boolean(editing)}
        size="lg"
        onClose={() => {
          if (!saving) {
            setEditing(null);
            setDialogError(null);
          }
        }}
        title={editing?.id ? 'Edit domain' : 'Add domain'}
        footer={
          <>
            <Button
              onClick={() => {
                setEditing(null);
                setDialogError(null);
              }}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={saving || !editing?.name.trim()}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        {editing && (
          <div className="space-y-4">
            {dialogError && (
              <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
                {dialogError}
              </div>
            )}
            {!editing.id && (
              <DomainStarter
                name={editing.name}
                positive={withDraft(editing.positive, editing.positiveDraft)}
                negative={withDraft(editing.negative, editing.negativeDraft)}
                onUseName={suggestedName => setEditing(prev => (prev ? { ...prev, name: suggestedName } : prev))}
                onAddPositive={word =>
                  setEditing(prev => (prev ? { ...prev, positive: addWords(prev.positive, [word]) } : prev))
                }
                onAddNegative={word =>
                  setEditing(prev => (prev ? { ...prev, negative: addWords(prev.negative, [word]) } : prev))
                }
                onAddAll={({ name, positive, negative }) =>
                  setEditing(prev =>
                    prev
                      ? {
                          ...prev,
                          ...(name ? { name } : {}),
                          positive: addWords(prev.positive, positive),
                          negative: addWords(prev.negative, negative)
                        }
                      : prev
                  )
                }
              />
            )}
            <Field label="Domain name">
              <input
                autoFocus
                value={editing.name}
                onChange={e => setEditing({ ...editing, name: e.target.value })}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <TokenInput
              label="Words to look for"
              hint="Press Enter or type a comma after each word. You can paste a comma-separated list."
              tone="accent"
              values={editing.positive}
              onChange={positive => setEditing(prev => (prev ? { ...prev, positive } : prev))}
              draft={editing.positiveDraft}
              onDraftChange={positiveDraft => setEditing(prev => (prev ? { ...prev, positiveDraft } : prev))}
            />
            <VariantHint words={[...effectivePositive, ...editing.rules.lists.always_keep_keywords]} />
            <KeywordSuggestions
              mode="words"
              name={editing.name}
              positive={withDraft(editing.positive, editing.positiveDraft)}
              negative={withDraft(editing.negative, editing.negativeDraft)}
              trackId={editing.id}
              onAdd={word => setEditing(prev => (prev ? { ...prev, positive: addWords(prev.positive, [word]) } : prev))}
            />
            {editing.id && (
              <KeywordSuggestions
                mode="missed"
                name={editing.name}
                positive={withDraft(editing.positive, editing.positiveDraft)}
                negative={withDraft(editing.negative, editing.negativeDraft)}
                trackId={editing.id}
                onAdd={word =>
                  setEditing(prev => (prev ? { ...prev, positive: addWords(prev.positive, [word]) } : prev))
                }
              />
            )}
            <GroupRuleFields
              state={editing.rules}
              onChange={update => setEditing(prev => (prev ? { ...prev, rules: update(prev.rules) } : prev))}
            />
            <TokenInput
              label="Ignore list"
              hint="Tenders with one of these words in the title are left out, unless a starred word matched."
              values={editing.negative}
              onChange={negative => setEditing(prev => (prev ? { ...prev, negative } : prev))}
              draft={editing.negativeDraft}
              onDraftChange={negativeDraft => setEditing(prev => (prev ? { ...prev, negativeDraft } : prev))}
            />
            {overlappingWords.length > 0 && (
              <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">
                In both lists (Ignore takes priority): {overlappingWords.join(', ')}
              </p>
            )}
            {editing.id && (
              <KeywordSuggestions
                mode="ignore"
                name={editing.name}
                positive={withDraft(editing.positive, editing.positiveDraft)}
                negative={withDraft(editing.negative, editing.negativeDraft)}
                trackId={editing.id}
                onAdd={word =>
                  setEditing(prev => (prev ? { ...prev, negative: addWords(prev.negative, [word]) } : prev))
                }
              />
            )}
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(deleting)}
        onClose={() => {
          if (!deletingBusy) {
            setDeleting(null);
            setDialogError(null);
          }
        }}
        title="Delete this domain?"
        footer={
          <>
            <Button
              onClick={() => {
                setDeleting(null);
                setDialogError(null);
              }}
              disabled={deletingBusy}
            >
              Keep it
            </Button>
            <Button
              variant="danger"
              disabled={deletingBusy}
              onClick={async () => {
                if (!deleting || deletingBusy) return;
                setDeletingBusy(true);
                setDialogError(null);
                try {
                  await Promise.resolve(onDeleteTrack(deleting.id));
                  setDeleting(null);
                } catch (errCaught) {
                  const err = asErrorLike(errCaught);
                  setDialogError(err?.message || 'Could not delete domain track.');
                } finally {
                  setDeletingBusy(false);
                }
              }}
            >
              {deletingBusy ? 'Deleting…' : 'Delete'}
            </Button>
          </>
        }
      >
        {dialogError && (
          <div role="alert" className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
            {dialogError}
          </div>
        )}
        <p>
          "{deleting?.name}" will be removed and tenders will be re-checked against your remaining domains. Tracked
          pipeline bids and bookmarks are kept.
        </p>
        {deletePreview && deletePreview.id === deleting?.id && (
          <div className="mt-3">
            <KeywordChangeLists preview={deletePreview.preview} />
          </div>
        )}
      </Dialog>

      <KeywordChangeConfirm
        preview={pending?.preview ?? null}
        busy={saving}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) void commitSave(pending.track);
        }}
      />
    </div>
  );
}
