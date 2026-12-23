import { useState } from 'react';
import { ChevronDown, ChevronRight, Gauge } from 'lucide-react';
import type { MarkingCriterionResult } from '../../../../shared/markingReviewTypes';
import { Button, Chip, Panel } from '../../../ui';
import { useMarkingReview } from './useMarkingReview';

function ScoreBar({ result }: { result: MarkingCriterionResult }) {
  const pct = result.max > 0 ? Math.round((result.score / result.max) * 100) : 0;
  return (
    <div
      role="img"
      aria-label={`${result.score} of ${result.max} marks`}
      className="h-1.5 w-28 overflow-hidden rounded bg-chip"
    >
      <div
        className={`h-full ${pct >= 80 ? 'bg-ok' : pct >= 50 ? 'bg-warn' : 'bg-danger'}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/**
 * Scores the current draft against the RFP's marked evaluation criteria (S2): marks per criterion, where marks are lost
 * and what to add. Run it before submission; the criteria come from the Compliance matrix.
 */
export function MarkingReviewPanel({ tenderId }: { tenderId: string }) {
  const { state, busy, error, run } = useMarkingReview(tenderId);
  const [open, setOpen] = useState(false);
  const latest = state?.latest ?? null;
  const canRun = Boolean(state && state.criteria_count > 0 && state.has_draft);

  return (
    <Panel className="space-y-2.5 p-3 text-xs" data-testid="marking-review-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="flex items-center gap-1 text-sm font-bold text-ink"
            aria-expanded={open}
            onClick={() => setOpen(o => !o)}
          >
            {open ? (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            )}
            Marking-scheme review
          </button>
          {latest && (
            <Chip tone={latest.total_score / Math.max(1, latest.total_max) >= 0.7 ? 'ok' : 'warn'}>
              {latest.total_score} of {latest.total_max} marks
            </Chip>
          )}
          {latest && state && !state.current && <Chip tone="warn">Draft or criteria changed since this review</Chip>}
        </div>
        <Button
          size="sm"
          onClick={() => void run(latest !== null && state?.current === true)}
          disabled={busy || !canRun}
        >
          <Gauge className="h-3.5 w-3.5" />
          {busy ? 'Scoring…' : latest ? (state?.current ? 'Score again' : 'Score the new draft') : 'Score the draft'}
        </Button>
      </div>

      {error && (
        <div role="alert" className="rounded bg-danger-soft px-2.5 py-1.5 font-medium text-danger">
          {error}
        </div>
      )}

      {state && state.criteria_count === 0 && (
        <p className="text-ink-muted">
          No evaluation criteria with marks yet. Read the RFP in the Compliance matrix above; criteria that carry marks
          are scored here.
        </p>
      )}
      {state && state.criteria_count > 0 && !state.has_draft && (
        <p className="text-ink-muted">
          {state.criteria_count} criteria worth {state.criteria_marks} marks are ready. Generate a technical proposal
          draft to score it.
        </p>
      )}
      {state && canRun && !latest && (
        <p className="text-ink-muted">
          Scores the latest draft against {state.criteria_count} criteria worth {state.criteria_marks} marks. It uses
          Claude once and is saved for these draft versions.
        </p>
      )}

      {latest && open && (
        <div className="space-y-2">
          <p className="text-2xs text-ink-muted">
            Scored {latest.draft_label} on {latest.created_at.slice(0, 16).replace('T', ' ')}.
            {latest.truncated && ' The draft was longer than the review can read, so its end was not scored.'}
          </p>
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
            {latest.results.map((r, i) => (
              <li key={r.requirement_id} className="space-y-1 px-3 py-2" data-testid="marking-row">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-[16rem] flex-1 font-medium text-ink">{r.text}</p>
                  <div className="flex items-center gap-2">
                    <ScoreBar result={r} />
                    <span
                      className="w-16 text-right font-semibold text-ink"
                      aria-label={`Marks for criterion ${i + 1}`}
                    >
                      {r.score} / {r.max}
                    </span>
                  </div>
                </div>
                {r.lost && (
                  <p className="text-ink-muted">
                    <span className="font-semibold text-ink">Marks lost: </span>
                    {r.lost}
                  </p>
                )}
                {r.add && (
                  <p className="text-ink-muted">
                    <span className="font-semibold text-ink">Add: </span>
                    {r.add}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {state && state.history.length > 0 && (
            <p className="text-2xs text-ink-muted">
              Earlier reviews:{' '}
              {state.history
                .slice(0, 5)
                .map(h => `${h.draft_label} ${h.total_score}/${h.total_max}`)
                .join(' · ')}
            </p>
          )}
        </div>
      )}
      {latest && !open && <p className="text-2xs text-ink-muted">Open the review to see where marks are lost.</p>}
    </Panel>
  );
}
