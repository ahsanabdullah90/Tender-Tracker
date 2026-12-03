import { useId, useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { Button, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { asErrorLike } from '../../../shared/errors.js';
import type { KeywordSuggestionItem, KeywordSuggestResponse } from './KeywordSuggestions';

export interface DomainStarterResponse extends KeywordSuggestResponse {
  suggestedName?: string | null;
  ignoreSuggestions?: KeywordSuggestionItem[];
}

interface DomainStarterProps {
  name: string;
  positive: string[];
  negative: string[];
  onUseName: (name: string) => void;
  onAddPositive: (word: string) => void;
  onAddNegative: (word: string) => void;
  onAddAll: (draft: { name?: string; positive: string[]; negative: string[] }) => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * "Start from a sentence" helper inside the Add domain dialog. One Gemini Flash-Lite call
 * turns a short plain-English description into a suggested name, positive keywords, and ignore
 * words; the operator approves individual chips or clicks Add all suggested, then clicks Save.
 */
export function DomainStarter({
  name,
  positive,
  negative,
  onUseName,
  onAddPositive,
  onAddNegative,
  onAddAll
}: DomainStarterProps) {
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DomainStarterResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const hintId = useId();

  const existing = new Set([...positive, ...negative].map(w => w.toLowerCase()));
  const shownPositive = (result?.suggestions || []).filter(s => !existing.has(s.word.toLowerCase()));
  const shownIgnore = (result?.ignoreSuggestions || []).filter(s => !existing.has(s.word.toLowerCase()));
  const suggestedName = result?.suggestedName?.trim() || null;
  const showNameSuggestion = Boolean(suggestedName && suggestedName.toLowerCase() !== name.trim().toLowerCase());
  const canDraft = description.trim().length >= 5 && !loading;

  const run = async () => {
    if (!canDraft) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiMutate<DomainStarterResponse>('/api/tracks/suggest', 'POST', {
        mode: 'starter',
        description: description.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        positive_keywords: positive,
        negative_keywords: negative
      });
      setResult(data);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setError(err?.message || 'Could not draft domain suggestions.');
      setResult(null);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-lg border border-line bg-surface-2/50 p-3 space-y-2.5" data-testid="domain-starter">
      <div>
        <label htmlFor={inputId} className="mb-1 block text-xs font-semibold text-ink-muted">
          Start from a sentence
        </label>
        <p id={hintId} className="mb-1.5 text-xs text-ink-muted">
          Describe the tenders you want in plain English and Gemini will draft a name and starter keywords.
        </p>
        <div className="flex gap-2">
          <input
            id={inputId}
            aria-describedby={hintId}
            value={description}
            onChange={e => setDescription(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && canDraft) {
                e.preventDefault();
                void run();
              }
            }}
            placeholder="e.g. Solar power and battery storage for schools, excluding streetlights"
            className={FIELD_INPUT_CLASS}
          />
          <Button size="sm" variant="secondary" onClick={() => void run()} disabled={!canDraft}>
            <Sparkles aria-hidden="true" className="h-4 w-4" />
            {loading ? 'Drafting…' : 'Draft domain'}
          </Button>
        </div>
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
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-ink-muted">
              {result.cached
                ? 'Saved suggestions (no new AI call).'
                : `AI suggestions used today: ${result.usage.used} of ${result.usage.limit}.`}
            </span>
            {(showNameSuggestion || shownPositive.length > 0 || shownIgnore.length > 0) && (
              <Button
                size="sm"
                variant="link"
                onClick={() =>
                  onAddAll({
                    ...(!name.trim() && suggestedName ? { name: suggestedName } : {}),
                    positive: shownPositive.map(s => s.word),
                    negative: shownIgnore.map(s => s.word)
                  })
                }
              >
                Add all suggested
              </Button>
            )}
          </div>

          {showNameSuggestion && suggestedName && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-ink-muted">Suggested name:</span>
              <button
                type="button"
                onClick={() => onUseName(suggestedName)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-accent/40 bg-accent-soft px-2.5 py-0.5 text-xs font-medium text-accent hover:brightness-95"
              >
                <Plus aria-hidden="true" className="h-3 w-3" />
                Use name: {suggestedName}
              </button>
            </div>
          )}

          {shownPositive.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs font-medium text-ink-muted">Words to look for</div>
              <ul aria-label={`Starter words: ${shownPositive.length} suggestions`} className="flex flex-wrap gap-1.5">
                {shownPositive.map(s => {
                  const detail = s.matches === 0 ? 'no current tenders' : plural(s.matches, 'tender', 'tenders');
                  return (
                    <li key={s.word}>
                      <button
                        type="button"
                        title={s.reason || undefined}
                        aria-label={`Add ${s.word} (${detail})`}
                        onClick={() => onAddPositive(s.word)}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-full border py-0.5 pl-1.5 pr-2.5 text-xs font-medium hover:bg-surface-2 ${
                          s.matches === 0 ? 'border-line text-ink-muted' : 'border-line bg-surface text-ink'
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
            </div>
          )}

          {shownIgnore.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs font-medium text-ink-muted">Ignore words</div>
              <ul
                aria-label={`Starter ignore words: ${shownIgnore.length} suggestions`}
                className="flex flex-wrap gap-1.5"
              >
                {shownIgnore.map(s => {
                  const detail = s.matches === 0 ? 'no current tenders' : plural(s.matches, 'tender', 'tenders');
                  return (
                    <li key={s.word}>
                      <button
                        type="button"
                        title={s.reason || undefined}
                        aria-label={`Ignore ${s.word} (${detail})`}
                        onClick={() => onAddNegative(s.word)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-line bg-surface py-0.5 pl-1.5 pr-2.5 text-xs font-medium text-ink hover:bg-surface-2"
                      >
                        <Plus aria-hidden="true" className="h-3 w-3" />
                        {s.word}
                        <span className="font-normal text-ink-muted">· {detail}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {!showNameSuggestion && shownPositive.length === 0 && shownIgnore.length === 0 && (
            <p role="status" className="text-xs text-ink-muted">
              All starter suggestions are already applied.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
