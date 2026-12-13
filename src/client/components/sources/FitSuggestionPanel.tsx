import { useEffect, useMemo, useState } from 'react';
import type { FitProfileSuggestion, TenderFitStatus } from '../../../shared/tenderFit';
import { Button, errorMessageOf } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { diffWords } from '../../utils/wordDiff';

interface FitSuggestionPanelProps {
  /** The saved line of work the suggestion is compared with. */
  profile: string;
  refreshKey?: string | number | null;
  /** True while the text box holds unsaved typing, which "Use this" would otherwise hide. */
  dirty: boolean;
  onApplied: (status: TenderFitStatus) => void;
  onMessage: (msg: string) => void;
}

/** "Suggested change": the weekly edit the AI drafted from your disagreements; nothing changes without a click. */
export function FitSuggestionPanel({ profile, refreshKey, dirty, onApplied, onMessage }: FitSuggestionPanelProps) {
  const [suggestion, setSuggestion] = useState<FitProfileSuggestion | null>(null);
  const [busy, setBusy] = useState<'use' | 'dismiss' | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiJson<{ suggestion: FitProfileSuggestion | null }>('/api/ai/fit/suggestion')
      .then(data => {
        if (!cancelled) setSuggestion(data?.suggestion ?? null);
      })
      .catch(() => {
        /* the card works without it; it is asked for again when the panel next loads */
      });
    return () => {
      cancelled = true;
    };
  }, [profile, refreshKey]);

  const parts = useMemo(() => (suggestion ? diffWords(profile, suggestion.text) : []), [profile, suggestion]);
  if (!suggestion) return null;

  const use = async () => {
    setBusy('use');
    try {
      const status = await apiMutate<TenderFitStatus>('/api/ai/fit/suggestion', 'POST', {
        created_at: suggestion.created_at
      });
      setSuggestion(null);
      onApplied(status);
      onMessage(`Line of work updated. ${status.pending} tenders will be scored again.`);
    } catch (err) {
      onMessage(errorMessageOf(err, 'Could not use the suggestion.'));
    } finally {
      setBusy(null);
    }
  };

  const dismiss = async () => {
    setBusy('dismiss');
    try {
      await apiMutate('/api/ai/fit/suggestion/dismiss', 'POST', { created_at: suggestion.created_at });
      setSuggestion(null);
      onMessage('Suggestion dismissed.');
    } catch (err) {
      onMessage(errorMessageOf(err, 'Could not dismiss the suggestion.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-accent bg-surface p-3" data-testid="fit-suggestion-panel">
      <h3 className="text-sm font-semibold text-ink">Suggested change</h3>
      <p className="text-xs text-ink-muted">
        Drafted from {suggestion.based_on_decision_count} tenders where your choice and the AI score differed. Nothing
        changes until you use it.
      </p>
      <p className="max-h-56 overflow-y-auto text-sm leading-relaxed text-ink">
        {parts.map((part, i) => (
          <span key={i}>
            {part.kind === 'added' ? (
              <ins className="rounded bg-ok-soft px-0.5 text-ok no-underline">{part.text}</ins>
            ) : part.kind === 'removed' ? (
              <del className="rounded bg-danger-soft px-0.5 text-danger">{part.text}</del>
            ) : (
              part.text
            )}{' '}
          </span>
        ))}
      </p>
      {suggestion.reasons.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-ink-muted">
          {suggestion.reasons.map(reason => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" disabled={dirty || busy !== null} onClick={() => void use()}>
          {busy === 'use' ? 'Saving…' : 'Use this'}
        </Button>
        <Button size="sm" disabled={busy !== null} onClick={() => void dismiss()}>
          {busy === 'dismiss' ? 'Dismissing…' : 'Dismiss'}
        </Button>
        {dirty && <span className="text-xs text-ink-muted">Save or undo your typing first.</span>}
      </div>
    </div>
  );
}
