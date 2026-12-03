import { useMemo, useState } from 'react';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import type { DomainTrack } from '../../../shared/types';
import { Button, Chip, Dialog, EmptyState, FIELD_INPUT_CLASS, Panel } from '../../ui';
import { Field, SourcesScreenProps } from './shared';
import { TokenInput, addWords, withDraft } from './TokenInput';
import { KeywordSuggestions } from './KeywordSuggestions';
import { DomainStarter } from './DomainStarter';
import { asErrorLike } from '../../../shared/errors.js';
import { keywordRoot } from '../../../shared/keywordUtils';

/** Chips shown per list before "Show all". */
export const KEYWORD_PREVIEW_COUNT = 12;

interface EditState {
  id?: string;
  name: string;
  positive: string[];
  negative: string[];
  positiveDraft: string;
  negativeDraft: string;
}

function ChipList({
  words,
  tone,
  expanded,
  query
}: {
  words: string[];
  tone?: 'accent';
  expanded: boolean;
  query: string;
}) {
  const shown = expanded ? words : words.slice(0, KEYWORD_PREVIEW_COUNT);
  return (
    <>
      {shown.map((k, idx) => {
        const hit = Boolean(query) && k.toLowerCase().includes(query);
        return (
          <span key={`${k}-${idx}`} className={hit ? 'rounded-full ring-2 ring-accent' : undefined}>
            <Chip tone={tone}>{k}</Chip>
          </span>
        );
      })}
    </>
  );
}

export function KeywordsTab({
  tracks,
  onSaveTrack,
  onDeleteTrack
}: Pick<SourcesScreenProps, 'tracks' | 'onSaveTrack' | 'onDeleteTrack'>) {
  const [editing, setEditing] = useState<EditState | null>(null);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState<DomainTrack | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const save = async () => {
    if (!editing || !editing.name.trim() || saving) return;
    const trimmedName = editing.name.trim();
    const conflict = tracks.find(t => t.id !== editing.id && t.name.trim().toLowerCase() === trimmedName.toLowerCase());
    if (conflict) {
      setDialogError(`A domain named "${conflict.name}" already exists.`);
      return;
    }
    setSaving(true);
    setDialogError(null);
    try {
      await Promise.resolve(
        onSaveTrack({
          id: editing.id,
          name: trimmedName,
          positive_keywords: withDraft(editing.positive, editing.positiveDraft),
          negative_keywords: withDraft(editing.negative, editing.negativeDraft)
        })
      );
      setEditing(null);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setDialogError(err?.message || 'Could not save domain track.');
    } finally {
      setSaving(false);
    }
  };

  const q = query.trim().toLowerCase();
  const visibleTracks = useMemo(
    () =>
      q
        ? tracks.filter(
            t =>
              t.name.toLowerCase().includes(q) ||
              t.positive_keywords.some(k => k.toLowerCase().includes(q)) ||
              t.negative_keywords.some(k => k.toLowerCase().includes(q))
          )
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
          A tender is tagged with a domain when its text contains one of the domain's words. Words in the Ignore list
          rule a tender out.
        </p>
        <Button
          variant="primary"
          onClick={() => {
            setDialogError(null);
            setEditing({ name: '', positive: [], negative: [], positiveDraft: '', negativeDraft: '' });
          }}
        >
          <Plus className="h-4 w-4" /> Add domain
        </Button>
      </div>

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
          {visibleTracks.map(t => {
            const total = t.positive_keywords.length + t.negative_keywords.length;
            const hidden =
              Math.max(0, t.positive_keywords.length - KEYWORD_PREVIEW_COUNT) +
              Math.max(0, t.negative_keywords.length - KEYWORD_PREVIEW_COUNT);
            const isOpen = Boolean(q) || expanded.has(t.id);
            const listId = `track-words-${t.id}`;
            return (
              <div
                key={t.id}
                className="flex items-start justify-between gap-4 border-b border-line px-5 py-4 last:border-b-0"
              >
                <div id={listId} className="min-w-0 space-y-2">
                  <div className="font-semibold">{t.name}</div>
                  <div className="flex flex-wrap gap-1.5">
                    <ChipList words={t.positive_keywords} tone="accent" expanded={isOpen} query={q} />
                  </div>
                  {t.negative_keywords.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-ink-muted">Ignore:</span>
                      <ChipList words={t.negative_keywords} expanded={isOpen} query={q} />
                    </div>
                  )}
                  {hidden > 0 && !q && (
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={listId}
                      onClick={() =>
                        setExpanded(prev => {
                          const next = new Set(prev);
                          if (next.has(t.id)) next.delete(t.id);
                          else next.add(t.id);
                          return next;
                        })
                      }
                      className="cursor-pointer rounded-md px-1 text-xs font-semibold text-accent hover:underline"
                    >
                      {isOpen ? 'Show fewer' : `Show all (${total})`}
                    </button>
                  )}
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Edit ${t.name}`}
                    onClick={() => {
                      setDialogError(null);
                      setEditing({
                        id: t.id,
                        name: t.name,
                        positive: [...t.positive_keywords],
                        negative: [...t.negative_keywords],
                        positiveDraft: '',
                        negativeDraft: ''
                      });
                    }}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete ${t.name}`}
                    onClick={() => {
                      setDialogError(null);
                      setDeleting(t);
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </Panel>
      )}
      <Dialog
        open={Boolean(editing)}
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
            <TokenInput
              label="Ignore list"
              hint="Tenders containing these words are left out."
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
      </Dialog>
    </div>
  );
}
