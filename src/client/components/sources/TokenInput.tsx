import { useId, useRef } from 'react';
import { X } from 'lucide-react';
import { HIT_AREA_32_CLASS } from '../../ui';
import { normalizeKeywordWhitespace } from '../../../shared/keywordUtils';

/** Splits typed or pasted text on commas and new lines, trimming, collapsing spaces and dropping blanks. */
export const splitWords = (text: string) => text.split(/[,\n]/).map(normalizeKeywordWhitespace).filter(Boolean);

/** Adds words to a list, skipping case-insensitive repeats, and keeps the order they were given in. */
export function addWords(list: string[], words: string[]): string[] {
  const next = [...list];
  const seen = new Set(next.map(w => w.toLowerCase()));
  for (const raw of words) {
    const clean = normalizeKeywordWhitespace(raw);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      next.push(clean);
    }
  }
  return next;
}

interface TokenInputProps {
  label: string;
  hint?: string;
  values: string[];
  onChange: (values: string[]) => void;
  /** Text typed but not yet turned into a word. The parent keeps it so Save can include it. */
  draft: string;
  onDraftChange: (draft: string) => void;
  tone?: 'accent' | 'neutral';
  autoFocus?: boolean;
}

/**
 * Word list editor: Enter or a comma adds the typed word, pasting a comma or line separated list
 * adds each word, × (or Backspace in an empty box) removes one.
 */
export function TokenInput({
  label,
  hint,
  values,
  onChange,
  draft,
  onDraftChange,
  tone = 'neutral',
  autoFocus
}: TokenInputProps) {
  const inputId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const commit = (text: string) => {
    const words = splitWords(text);
    if (words.length > 0) onChange(addWords(values, words));
  };

  const chipClass = tone === 'accent' ? 'bg-accent-soft text-accent' : 'border border-line bg-chip text-ink';

  return (
    <div>
      <label htmlFor={inputId} className="mb-1 block text-xs font-semibold text-ink-muted">
        {label}
      </label>
      <div
        className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1.5 focus-within:border-accent"
        onClick={e => {
          if (e.target === e.currentTarget) inputRef.current?.focus();
        }}
      >
        {values.length > 0 && (
          <ul aria-label={`${label}: ${values.length} ${values.length === 1 ? 'word' : 'words'}`} className="contents">
            {values.map((v, i) => (
              <li
                key={`${v}-${i}`}
                className={`inline-flex items-center gap-1 rounded-full py-0.5 pl-2.5 pr-1 text-xs font-medium ${chipClass}`}
              >
                {v}
                <button
                  type="button"
                  aria-label={`Remove ${v}`}
                  onClick={() => onChange(values.filter((_, j) => j !== i))}
                  className={`inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-full hover:bg-surface-2 ${HIT_AREA_32_CLASS}`}
                >
                  <X aria-hidden="true" className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          ref={inputRef}
          id={inputId}
          autoFocus={autoFocus}
          value={draft}
          aria-describedby={hint ? hintId : undefined}
          placeholder={values.length === 0 ? 'Type a word, then Enter or comma' : ''}
          onChange={e => {
            const text = e.target.value;
            if (/[,\n]/.test(text)) {
              const parts = text.split(/[,\n]/);
              const rest = parts.pop() ?? '';
              commit(parts.join(','));
              onDraftChange(rest.trimStart());
            } else {
              onDraftChange(text);
            }
          }}
          onPaste={e => {
            const pasted = e.clipboardData.getData('text');
            if (!/[,\n]/.test(pasted)) return;
            e.preventDefault();
            commit(`${draft},${pasted}`);
            onDraftChange('');
          }}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit(draft);
              onDraftChange('');
            } else if (e.key === 'Backspace' && draft === '' && values.length > 0) {
              onChange(values.slice(0, -1));
            }
          }}
          onBlur={() => {
            if (draft.trim()) {
              commit(draft);
              onDraftChange('');
            }
          }}
          className="min-w-32 flex-1 bg-transparent px-1 py-1 text-sm outline-none placeholder:text-ink-muted"
        />
      </div>
      {hint && (
        <span id={hintId} className="mt-1 block text-xs text-ink-muted">
          {hint}
        </span>
      )}
    </div>
  );
}

/** Merges a list with any words still being typed, for saving. */
export function withDraft(values: string[], draft: string): string[] {
  return addWords(values, splitWords(draft));
}

export type { TokenInputProps };
