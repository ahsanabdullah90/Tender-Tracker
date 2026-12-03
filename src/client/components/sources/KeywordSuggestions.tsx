import { useEffect, useRef, useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { Button } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { useResetOnChange } from '../../utils/hooks';
import { asErrorLike } from '../../../shared/errors.js';
import { keywordRoot } from '../../../shared/keywordUtils';

export type KeywordSuggestMode = 'words' | 'ignore' | 'missed';

export interface KeywordSuggestionItem {
  word: string;
  reason: string;
  matches: number;
  keptHidden?: number;
}

export interface KeywordSuggestResponse {
  status: 'ok' | 'no_key' | 'disabled' | 'limit_reached' | 'unavailable' | 'no_passed' | 'no_missed';
  message?: string;
  suggestions: KeywordSuggestionItem[];
  cached: boolean;
  model: string | null;
  usage: { used: number; limit: number };
}

interface KeywordSuggestionsProps {
  mode: KeywordSuggestMode;
  name: string;
  positive: string[];
  negative: string[];
  trackId?: string;
  /** Adds an accepted word to the matching list in the dialog (nothing is saved until Save). */
  onAdd: (word: string) => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * "Suggest words" / "Suggest ignore words" for the domain dialog. One Gemini call per click
 * (cached on the server for 30 days); each suggestion shows how many tenders it would match,
 * counted locally. The operator adds words one by one; nothing is saved automatically.
 */
export function KeywordSuggestions({ mode, name, positive, negative, trackId, onAdd }: KeywordSuggestionsProps) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<KeywordSuggestResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trackerRef = useRef({ seq: 0 });

  useResetOnChange(trackId, () => {
    trackerRef.current.seq++;
    setLoading(false);
    setResult(null);
    setError(null);
  });

  useEffect(() => {
    const tracker = trackerRef.current;
    return () => {
      tracker.seq++;
    };
  }, []);

  const label =
    mode === 'words' ? 'Suggest words' : mode === 'missed' ? 'Catch missed tenders' : 'Suggest ignore words';
  const listRoots = new Set([...positive, ...negative].map(keywordRoot));
  const shown = (result?.suggestions || []).filter(s => !listRoots.has(keywordRoot(s.word)));

  const run = async () => {
    if (!name.trim() || loading) return;
    const tracker = trackerRef.current;
    const seq = ++tracker.seq;
    setLoading(true);
    setError(null);
    try {
      const data = await apiMutate<KeywordSuggestResponse>('/api/tracks/suggest', 'POST', {
        mode,
        name: name.trim(),
        positive_keywords: positive,
        negative_keywords: negative,
        ...(trackId ? { track_id: trackId } : {})
      });
      if (seq !== tracker.seq) return;
      setResult(data);
    } catch (errCaught) {
      if (seq !== tracker.seq) return;
      const err = asErrorLike(errCaught);
      setError(err?.message || 'Could not get suggestions.');
      setResult(null);
    } finally {
      if (seq === tracker.seq) setLoading(false);
    }
  };

  return (
    <div className="mt-2 space-y-2" data-testid={`keyword-suggestions-${mode}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => void run()} disabled={loading || !name.trim()}>
          <Sparkles aria-hidden="true" className="h-4 w-4" />
          {loading ? 'Asking Gemini…' : label}
        </Button>
        {!name.trim() && <span className="text-xs text-ink-muted">Enter a domain name first.</span>}
        {result?.status === 'ok' && (
          <span className="text-xs text-ink-muted">
            {result.cached
              ? 'Saved suggestions (no new AI call).'
              : `AI suggestions used today: ${result.usage.used} of ${result.usage.limit}.`}
          </span>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {result && result.status !== 'ok' && result.message && (
        <p role="status" className="text-xs text-ink-muted">
          {result.message}
        </p>
      )}

      {result?.status === 'ok' && (
        <>
          {shown.length === 0 ? (
            <p role="status" className="text-xs text-ink-muted">
              No new suggestions. Everything suggested is already in your lists.
            </p>
          ) : (
            <ul aria-label={`${label}: ${shown.length} suggestions`} className="flex flex-wrap gap-1.5">
              {shown.map(s => {
                const zero = s.matches === 0;
                const risky = mode === 'ignore' && (s.keptHidden ?? 0) > 0;
                const detail =
                  mode === 'words'
                    ? zero
                      ? 'no current tenders'
                      : plural(s.matches, 'tender', 'tenders')
                    : mode === 'missed'
                      ? zero
                        ? 'no missed tenders'
                        : plural(s.matches, 'missed tender', 'missed tenders')
                      : `${plural(s.matches, 'passed tender', 'passed tenders')}${
                          risky ? ` · also hides ${plural(s.keptHidden ?? 0, 'other', 'others')}` : ''
                        }`;
                return (
                  <li key={s.word}>
                    <button
                      type="button"
                      title={s.reason || undefined}
                      aria-label={`Add ${s.word} (${detail})`}
                      onClick={() => onAdd(s.word)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-full border py-0.5 pl-1.5 pr-2.5 text-xs font-medium hover:bg-surface-2 ${
                        risky
                          ? 'border-warn bg-warn-soft text-warn'
                          : zero
                            ? 'border-line text-ink-muted'
                            : 'border-line bg-surface text-ink'
                      }`}
                    >
                      <Plus aria-hidden="true" className="h-3 w-3" />
                      {s.word}
                      <span className="font-normal text-ink-muted">· {detail}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-xs text-ink-muted">
            Click a word to add it, then Save. Hover a word to see why it was suggested. Only the domain name, your
            words and public tender titles are sent to Google Gemini.
          </p>
        </>
      )}
    </div>
  );
}
