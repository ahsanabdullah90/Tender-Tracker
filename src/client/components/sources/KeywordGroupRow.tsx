import { Pencil, Star, Trash2 } from 'lucide-react';
import type { DomainTrack } from '../../../shared/types';
import { Button, Chip } from '../../ui';

/** Chips shown per list before "Show all". */
export const KEYWORD_PREVIEW_COUNT = 12;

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

function RuleLine({
  label,
  words,
  expanded,
  query
}: {
  label: string;
  words?: string[];
  expanded: boolean;
  query: string;
}) {
  if (!words || words.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs font-semibold text-ink-muted">{label}:</span>
      <ChipList words={words} expanded={expanded} query={query} />
    </div>
  );
}

/** All words of a group, for search and for the "Show all (N)" count. */
export const groupWords = (t: DomainTrack) => [
  ...t.positive_keywords,
  ...(t.always_keep_keywords ?? []),
  ...(t.required_keywords ?? []),
  ...(t.buyer_keywords ?? []),
  ...t.negative_keywords
];

/** One keyword group on the Keywords page: its lists, an on/off switch, Edit and Delete. */
export function KeywordGroupRow({
  track: t,
  query,
  expanded,
  onToggleExpanded,
  onEdit,
  onDelete,
  onToggleActive
}: {
  track: DomainTrack;
  query: string;
  expanded: boolean;
  onToggleExpanded: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleActive?: () => void;
}) {
  const lists = [
    t.positive_keywords,
    t.always_keep_keywords,
    t.required_keywords,
    t.buyer_keywords,
    t.negative_keywords
  ];
  const total = groupWords(t).length;
  const hidden = lists.reduce((sum, l) => sum + Math.max(0, (l?.length ?? 0) - KEYWORD_PREVIEW_COUNT), 0);
  const isOpen = Boolean(query) || expanded;
  const listId = `track-words-${t.id}`;
  const off = !t.is_active;
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4 last:border-b-0">
      <div id={listId} className={`min-w-0 space-y-2 ${off ? 'opacity-60' : ''}`}>
        <div className="font-semibold">
          {t.name}
          {off && <span className="ml-2 text-xs font-normal text-ink-muted">(switched off)</span>}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <ChipList words={t.positive_keywords} tone="accent" expanded={isOpen} query={query} />
        </div>
        {(t.always_keep_keywords ?? []).length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Star aria-label="Always keep" className="h-3.5 w-3.5 text-accent" />
            <ChipList words={t.always_keep_keywords ?? []} tone="accent" expanded={isOpen} query={query} />
          </div>
        )}
        <RuleLine label="Only together with" words={t.required_keywords} expanded={isOpen} query={query} />
        <RuleLine label="Buyers" words={t.buyer_keywords} expanded={isOpen} query={query} />
        <RuleLine label="Ignore" words={t.negative_keywords} expanded={isOpen} query={query} />
        {t.use_common_ignore ? <div className="text-xs text-ink-muted">Uses the common ignore list</div> : null}
        {hidden > 0 && !query && (
          <button
            type="button"
            aria-expanded={isOpen}
            aria-controls={listId}
            onClick={onToggleExpanded}
            className="cursor-pointer rounded-md px-1 text-xs font-semibold text-accent hover:underline"
          >
            {isOpen ? 'Show fewer' : `Show all (${total})`}
          </button>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onToggleActive && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`${off ? 'Switch on' : 'Switch off'} ${t.name}`}
            onClick={onToggleActive}
          >
            {off ? 'Switch on' : 'Switch off'}
          </Button>
        )}
        <Button size="sm" variant="ghost" aria-label={`Edit ${t.name}`} onClick={onEdit}>
          <Pencil className="h-4 w-4" />
        </Button>
        <Button size="sm" variant="ghost" aria-label={`Delete ${t.name}`} onClick={onDelete}>
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
