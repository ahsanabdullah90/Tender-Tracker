import React from 'react';
import { Flag } from 'lucide-react';
import type { Tender } from '../../../shared/types';
import {
  BID_OUTCOMES,
  WINNER_MAX_CHARS,
  type BidOutcomeDetails,
  type BidOutcomeStatus
} from '../../../shared/bidOutcome';
import { asErrorLike } from '../../../shared/errors.js';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../ui';
import { ReasonChips, TenderSummaryCard } from './confirmDialogBodies';

export interface BidOutcomeDialogProps {
  tender: Tender;
  /** The result already chosen (a move to Won, Lost or Cancelled), or null to ask for it. */
  initialOutcome: BidOutcomeStatus | null;
  /** Saved details, when an existing result is edited. */
  initialDetails?: BidOutcomeDetails;
  /** Editing keeps the result and changes only the score and winner. */
  editing?: boolean;
  onClose: () => void;
  onConfirm: (outcome: BidOutcomeStatus, details: BidOutcomeDetails) => Promise<void> | void;
}

const HELP: Record<BidOutcomeStatus, string> = {
  Won: 'Counts towards your win rate. Files and notes are kept.',
  Lost: 'You bid and it was not awarded to you. Counts towards your win rate. Files and notes are kept.',
  Cancelled: 'The buyer cancelled it. Does not count towards your win rate. Files and notes are kept.'
};

/** An empty box is no score; anything outside 0 to 100 is refused. */
function parseScore(text: string): { ok: boolean; score: number | null } {
  if (!text.trim()) return { ok: true, score: null };
  const score = Number(text);
  return Number.isFinite(score) && score >= 0 && score <= 100 ? { ok: true, score } : { ok: false, score: null };
}

/** Asks for the result of a bid: Won, Lost or Cancelled, with an optional score and winner (EX-1b). Mount it to open it. */
export function BidOutcomeDialog({
  tender,
  initialOutcome,
  initialDetails,
  editing = false,
  onClose,
  onConfirm
}: BidOutcomeDialogProps) {
  const [outcome, setOutcome] = React.useState<BidOutcomeStatus | null>(initialOutcome);
  const [scoreText, setScoreText] = React.useState(initialDetails?.score?.toString() ?? '');
  const [winner, setWinner] = React.useState(initialDetails?.winner ?? '');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const scoreId = React.useId();
  const winnerId = React.useId();
  const parsed = parseScore(scoreText);
  const asksWinner = outcome === null || outcome === 'Lost';

  const confirm = async () => {
    if (!outcome || !parsed.ok || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onConfirm(outcome, { score: parsed.score, winner: asksWinner ? winner.trim() || null : null });
      onClose();
    } catch (err) {
      setError(asErrorLike(err).message || 'Could not save the result. Please try again.');
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      size="md"
      onClose={() => {
        if (!saving) onClose();
      }}
      title={editing ? 'Score and winner' : 'What was the result?'}
      subtitle={`Currently in ${tender.pipeline_status}`}
      icon={
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Flag aria-hidden="true" className="h-5 w-5" />
        </div>
      }
      footer={
        <>
          <Button variant="secondary" autoFocus onClick={onClose} disabled={saving}>
            Keep as is
          </Button>
          <Button variant="primary" onClick={() => void confirm()} disabled={saving || !outcome || !parsed.ok}>
            {saving ? 'Saving…' : editing || !outcome ? 'Save' : `Mark as ${outcome.toLowerCase()}`}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs text-ink-muted">
        <TenderSummaryCard tender={tender} />
        {!editing && (
          <ReasonChips
            label="Result"
            options={BID_OUTCOMES}
            selected={outcome ? [outcome] : []}
            onPick={option => setOutcome(option as BidOutcomeStatus)}
          />
        )}
        {outcome && !editing && <p>{HELP[outcome]}</p>}
        <div>
          <label htmlFor={scoreId} className="mb-1 block font-semibold text-ink">
            Your score out of 100 (optional)
          </label>
          <input
            id={scoreId}
            type="text"
            inputMode="decimal"
            value={scoreText}
            aria-invalid={!parsed.ok}
            onChange={e => setScoreText(e.target.value)}
            className={FIELD_INPUT_CLASS}
          />
          {!parsed.ok && <p className="mt-1 text-danger">Enter a number from 0 to 100.</p>}
        </div>
        {asksWinner && (
          <div>
            <label htmlFor={winnerId} className="mb-1 block font-semibold text-ink">
              Who won (optional)
            </label>
            <input
              id={winnerId}
              type="text"
              value={winner}
              maxLength={WINNER_MAX_CHARS}
              onChange={e => setWinner(e.target.value)}
              className={FIELD_INPUT_CLASS}
            />
          </div>
        )}
        {error && (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-danger">
            {error}
          </div>
        )}
      </div>
    </Dialog>
  );
}
