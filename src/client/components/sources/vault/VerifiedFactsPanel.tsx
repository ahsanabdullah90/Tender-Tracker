/** Firm Vault "Verified facts" panel: typed knowledge cards with verification, expiry and delete actions. */
import { CheckCircle2, Plus, Trash2 } from 'lucide-react';
import type { KnowledgeCard } from '../../../../shared/types';
import { Button, Chip, Panel } from '../../../ui';
import { humanizeCode } from '../../../utils/format';

const DAY_MS = 86_400_000;

/** Expiry state of a dated card, for its status chip. */
export function expiryStatus(
  validUntil: string | null | undefined,
  now = Date.now()
): { tone: 'danger' | 'warn' | 'neutral'; label: string } | null {
  if (!validUntil) return null;
  const end = new Date(`${validUntil.slice(0, 10)}T23:59:59`).getTime();
  if (Number.isNaN(end)) return null;
  const days = Math.floor((end - now) / DAY_MS);
  const date = new Date(end).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  if (end < now) return { tone: 'danger', label: `Expired ${date}` };
  if (days <= 30) return { tone: 'warn', label: days === 0 ? 'Expires today' : `Expires in ${days} days` };
  return { tone: 'neutral', label: `Valid until ${date}` };
}

export interface VerifiedFactsPanelProps {
  cards: KnowledgeCard[];
  canAdd: boolean;
  busyDeleteId: string | null;
  onAdd: () => void;
  onToggleVerify: (card: KnowledgeCard) => void;
  onDelete: (card: KnowledgeCard) => void;
}

export function VerifiedFactsPanel({
  cards,
  canAdd,
  busyDeleteId,
  onAdd,
  onToggleVerify,
  onDelete
}: VerifiedFactsPanelProps) {
  return (
    <Panel className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-bold">Verified facts</h2>
        </div>
        <Button size="sm" disabled={!canAdd} onClick={onAdd}>
          <Plus className="h-3.5 w-3.5" />
          Add card
        </Button>
      </div>

      {cards.length === 0 ? (
        <p className="text-xs text-ink-muted">No facts yet. Extract them from a document above or add one by hand.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {cards.map(card => {
            const expiry = expiryStatus(card.valid_until);
            return (
              <li key={card.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <div className="min-w-0 space-y-1">
                  <div className="truncate font-semibold">{card.title}</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Chip>{humanizeCode(card.card_type)}</Chip>
                    <Chip tone={card.verified ? 'ok' : 'warn'}>{card.verified ? 'Verified' : 'Unverified'}</Chip>
                    {expiry && (
                      <span data-testid="card-expiry">
                        <Chip tone={expiry.tone}>{expiry.label}</Chip>
                      </span>
                    )}
                  </div>
                  {typeof card.fields?.summary === 'string' && card.fields.summary && (
                    <div className="text-ink-muted">{card.fields.summary}</div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button size="sm" variant="secondary" onClick={() => onToggleVerify(card)}>
                    {card.verified ? 'Unverify' : 'Verify'}
                  </Button>
                  <button
                    type="button"
                    aria-label={`Delete card ${card.title}`}
                    disabled={busyDeleteId === card.id}
                    onClick={() => onDelete(card)}
                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
