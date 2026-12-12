import { useEffect, useState } from 'react';
import { Plus, Sparkles, X } from 'lucide-react';
import type { FilteredRecoverySuggestion } from '../../../shared/filteredTypes';
import type { KeywordChangeResult } from '../../../shared/keywordChangeTypes';
import type { DomainTrack } from '../../../shared/types';
import { Button, FIELD_INPUT_CLASS, errorMessageOf, useToast } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';

interface FilteredRecoveryBannerProps {
  suggestion: FilteredRecoverySuggestion;
  onDismiss: () => void;
  onKeywordAdded?: () => void;
}

/** Suggests missing keyword phrases (or Always-keep terms) right after bringing back a filtered tender. */
export function FilteredRecoveryBanner({ suggestion, onDismiss, onKeywordAdded }: FilteredRecoveryBannerProps) {
  const toast = useToast();
  const [tracks, setTracks] = useState<DomainTrack[]>([]);
  const [selectedPhrases, setSelectedPhrases] = useState<string[]>(() =>
    suggestion.candidates[0] ? [suggestion.candidates[0].phrase] : []
  );
  const [trackId, setTrackId] = useState<string>(suggestion.suggestedTrackId ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiJson<DomainTrack[]>('/api/tracks')
      .then(list => {
        if (cancelled || !Array.isArray(list)) return;
        const active = list.filter(t => t.is_active !== 0);
        const pool = active.length > 0 ? active : list;
        setTracks(pool);
        setTrackId(prev => (prev && pool.some(t => t.id === prev) ? prev : (pool[0]?.id ?? '')));
      })
      .catch(() => {
        /* tracks are optional; the banner still explains why the listing was filtered */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const togglePhrase = (phrase: string) => {
    setSelectedPhrases(prev => (prev.includes(phrase) ? prev.filter(p => p !== phrase) : [...prev, phrase]));
  };

  const usesAlwaysKeep = suggestion.candidates[0]?.kind === 'always_keep';
  const targetTrack = tracks.find(t => t.id === trackId) ?? null;

  const applyKeywords = () => {
    if (!targetTrack || selectedPhrases.length === 0) return;
    setSaving(true);

    const mergeList = (existing: string[] | undefined, additions: string[]) => {
      const base = [...(existing ?? [])];
      const seen = new Set(base.map(w => w.trim().toLowerCase()));
      for (const word of additions) {
        const clean = word.trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          base.push(clean);
        }
      }
      return base;
    };

    const updatedTrack = {
      id: targetTrack.id,
      name: targetTrack.name,
      positive_keywords: usesAlwaysKeep
        ? targetTrack.positive_keywords
        : mergeList(targetTrack.positive_keywords, selectedPhrases),
      negative_keywords: targetTrack.negative_keywords,
      buyer_keywords: targetTrack.buyer_keywords,
      required_keywords: targetTrack.required_keywords,
      always_keep_keywords: usesAlwaysKeep
        ? mergeList(targetTrack.always_keep_keywords, selectedPhrases)
        : targetTrack.always_keep_keywords,
      use_common_ignore: targetTrack.use_common_ignore,
      is_active: targetTrack.is_active
    };

    apiMutate<KeywordChangeResult>('/api/tracks/apply', 'POST', {
      changes: [{ type: 'save', track: updatedTrack }]
    })
      .then(result => {
        const addedLabel = selectedPhrases.join(', ');
        toast.success(
          `Added "${addedLabel}" to ${targetTrack.name}`,
          result.returned > 0 ? `${result.returned} filtered tenders moved back to the Inbox.` : undefined,
          result.changeId
            ? {
                action: {
                  label: 'Undo',
                  onClick: () => {
                    void apiMutate(`/api/tracks/changes/${result.changeId}/undo`, 'POST', {})
                      .then(() => toast.info('Undone keyword update'))
                      .catch(err => toast.error("Couldn't undo keyword update", errorMessageOf(err)));
                  }
                }
              }
            : undefined
        );
        onKeywordAdded?.();
        onDismiss();
      })
      .catch(err => toast.error("Couldn't update keyword group", errorMessageOf(err)))
      .finally(() => setSaving(false));
  };

  return (
    <section
      data-testid="filtered-recovery-banner"
      aria-label="Keyword recovery helper"
      className="mt-3 rounded-xl border border-accent/30 bg-accent-soft/40 p-3 text-xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-ink">
          <Sparkles aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
          Catch similar tenders next time
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss keyword helper"
          className="cursor-pointer rounded p-0.5 text-ink-muted hover:text-ink"
        >
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>

      <p className="mt-1 text-ink-muted">{suggestion.note}</p>

      {suggestion.candidates.length > 0 && tracks.length > 0 ? (
        <div className="mt-2.5 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {suggestion.candidates.map(c => {
              const selected = selectedPhrases.includes(c.phrase);
              return (
                <button
                  key={c.phrase}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => togglePhrase(c.phrase)}
                  className={`cursor-pointer rounded-full border px-2.5 py-0.5 font-medium transition ${
                    selected
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-line bg-surface text-ink hover:border-accent/60'
                  }`}
                >
                  {c.phrase}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Keyword group"
              value={trackId}
              onChange={e => setTrackId(e.target.value)}
              className={`${FIELD_INPUT_CLASS} h-8 w-auto min-w-44 text-xs`}
            >
              {tracks.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="primary"
              disabled={saving || selectedPhrases.length === 0 || !targetTrack}
              onClick={applyKeywords}
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              {saving ? 'Adding…' : usesAlwaysKeep ? 'Add to Always keep' : 'Add to keywords'}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
