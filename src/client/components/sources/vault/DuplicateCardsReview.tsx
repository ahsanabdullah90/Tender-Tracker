/** Firm Vault duplicate card review: side-by-side primary/duplicate pairs with a merge action (Upgrade 4.4). */
import { Copy } from 'lucide-react';
import type { DuplicateCardPair } from '../../../../shared/types';
import { Button, Chip } from '../../../ui';
import { humanizeCode } from '../../../utils/format';

export interface DuplicateCardsReviewProps {
  pairs: DuplicateCardPair[];
  mergingId: string | null;
  onMerge: (pair: DuplicateCardPair) => void;
}

export function DuplicateCardsReview({ pairs, mergingId, onMerge }: DuplicateCardsReviewProps) {
  if (pairs.length === 0) return null;
  return (
    <section
      aria-label="Potential duplicate cards"
      className="space-y-3 rounded-lg border border-warn/30 bg-warn-soft px-4 py-3 text-xs"
    >
      <div className="flex items-center gap-2 font-semibold text-warn">
        <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
        <h2>Potential duplicate cards ({pairs.length})</h2>
      </div>
      <p className="text-ink-muted">
        These cards look like the same project or person extracted from different documents. Merging keeps the primary
        card, fills its empty fields from the duplicate, keeps the later expiry date and deletes the duplicate.
      </p>
      <ul className="space-y-2">
        {pairs.map(pair => (
          <li
            key={`${pair.primary.id}:${pair.duplicate.id}`}
            className="grid gap-2 rounded-lg border border-line bg-surface p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-center"
          >
            {(['primary', 'duplicate'] as const).map(side => {
              const c = pair[side];
              return (
                <div key={side} className="min-w-0" data-testid={`dup-${side}`}>
                  <div className="text-2xs uppercase tracking-wide text-ink-muted">
                    {side === 'primary' ? 'Primary (kept)' : 'Duplicate (removed)'}
                  </div>
                  <div className="truncate font-semibold">{c.title}</div>
                  <div className="mt-0.5 flex flex-wrap gap-1">
                    <Chip>{humanizeCode(c.card_type)}</Chip>
                    <Chip tone={c.verified ? 'ok' : 'warn'}>{c.verified ? 'Verified' : 'Unverified'}</Chip>
                    <Chip>{Object.keys(c.fields || {}).length} fields</Chip>
                  </div>
                </div>
              );
            })}
            <Button
              size="sm"
              variant="primary"
              disabled={mergingId !== null}
              aria-label={`Merge "${pair.duplicate.title}" into "${pair.primary.title}"`}
              onClick={() => onMerge(pair)}
            >
              {mergingId === pair.duplicate.id ? 'Merging…' : 'Merge into Primary'}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
