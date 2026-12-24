import React from 'react';
import type { Tender } from '../../../shared/types';
import { OUTCOME_SCORES, isBidOutcome, type BidOutcome } from '../../../shared/bidOutcome';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { Button } from '../../ui';
import { BidOutcomeDialog } from './BidOutcomeDialog';

/** Scores and winner of a Won, Lost or Cancelled bid in the tender panel, with a way to add them later (EX-1b). */
export function BidOutcomeLine({ tender }: { tender: Tender }) {
  const status = tender.pipeline_status;
  const [saved, setSaved] = React.useState<{ key: string; value: BidOutcome } | null>(null);
  const [editing, setEditing] = React.useState(false);
  const key = `${tender.id}|${status}`;
  const url = `/api/tenders/${encodeURIComponent(tender.id)}/outcome`;

  React.useEffect(() => {
    if (!isBidOutcome(status)) return;
    let live = true;
    apiJson<BidOutcome>(url)
      .then(value => live && setSaved({ key, value }))
      .catch(() => live && setSaved(null));
    return () => {
      live = false;
    };
  }, [key, status, url]);

  const outcome = saved?.key === key ? saved.value : null;
  if (!isBidOutcome(status) || !outcome) return null;
  const parts = [
    ...OUTCOME_SCORES.map(s => {
      const score = outcome[s.score];
      const max = outcome[s.max];
      if (score === null) return null;
      return max === null ? `${s.label} ${score} (total not given)` : `${s.label} ${score} of ${max}`;
    }),
    outcome.winner ? `Winner: ${outcome.winner}` : null
  ].filter(Boolean);

  return (
    <div data-testid="bid-outcome-line">
      <div className="text-xs text-ink-muted">Result</div>
      <div className="flex items-center gap-2 text-sm font-semibold">
        {[status, ...parts].join(' · ')}
        <Button size="sm" onClick={() => setEditing(true)}>
          {parts.length > 0 ? 'Edit result' : status === 'Lost' ? 'Add scores or winner' : 'Add scores'}
        </Button>
      </div>
      {editing && (
        <BidOutcomeDialog
          tender={tender}
          initialOutcome={status}
          initialDetails={outcome}
          editing
          onClose={() => setEditing(false)}
          onConfirm={async (_outcome, details) => {
            const value = await apiMutate<BidOutcome>(url, 'PUT', details);
            setSaved({ key, value });
          }}
        />
      )}
    </div>
  );
}
