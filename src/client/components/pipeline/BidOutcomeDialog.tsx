import React from 'react';
import { Flag } from 'lucide-react';
import type { Tender } from '../../../shared/types';
import {
  BID_OUTCOMES,
  DEFAULT_SCORE_MAX,
  WINNER_MAX_CHARS,
  fillOutcomeDetails,
  outcomeDetailsProblem,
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
  /** Editing keeps the result and changes only the scores and winner. */
  editing?: boolean;
  onClose: () => void;
  onConfirm: (outcome: BidOutcomeStatus, details: BidOutcomeDetails) => Promise<void> | void;
}

const HELP: Record<BidOutcomeStatus, string> = {
  Won: 'Counts towards your win rate. Files and notes are kept.',
  Lost: 'You bid and it was not awarded to you. Counts towards your win rate. Files and notes are kept.',
  Cancelled: 'The client cancelled it. Does not count towards your win rate. Files and notes are kept.'
};

interface ScoreText {
  score: string;
  max: string;
}

const scoreText = (score: number | null | undefined, max: number | null | undefined): ScoreText => ({
  score: score?.toString() ?? '',
  max: (max ?? DEFAULT_SCORE_MAX).toString()
});
const toNumber = (text: string): number | null => (text.trim() ? Number(text) : null);

function ScoreFields(props: {
  label: string;
  value: ScoreText;
  invalid: boolean;
  onChange: (next: ScoreText) => void;
}) {
  const { label, value, invalid, onChange } = props;
  const box = (text: string, field: keyof ScoreText) => (
    <label className="block">
      <span className="mb-1 block font-semibold text-ink">{text}</span>
      <input
        type="text"
        inputMode="decimal"
        value={value[field]}
        aria-invalid={invalid}
        onChange={e => onChange({ ...value, [field]: e.target.value })}
        className={FIELD_INPUT_CLASS}
      />
    </label>
  );
  return (
    <div className="grid grid-cols-2 gap-3">
      {box(`${label} score (optional)`, 'score')}
      {box(`${label} score is out of`, 'max')}
    </div>
  );
}

/** Asks for the result of a bid: Won, Lost or Cancelled, with optional scores and winner (EX-1b). Mount it to open it. */
export function BidOutcomeDialog({
  tender,
  initialOutcome,
  initialDetails,
  editing = false,
  onClose,
  onConfirm
}: BidOutcomeDialogProps) {
  const [outcome, setOutcome] = React.useState<BidOutcomeStatus | null>(initialOutcome);
  const [technical, setTechnical] = React.useState(() =>
    scoreText(initialDetails?.technical_score, initialDetails?.technical_max)
  );
  const [combined, setCombined] = React.useState(() =>
    scoreText(initialDetails?.combined_score, initialDetails?.combined_max)
  );
  const [winner, setWinner] = React.useState(initialDetails?.winner ?? '');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const winnerId = React.useId();
  const asksWinner = outcome === null || outcome === 'Lost';

  // Saved fields this dialog does not show (financial score, weight) go back unchanged.
  const details = fillOutcomeDetails({
    ...initialDetails,
    technical_score: toNumber(technical.score),
    technical_max: technical.score.trim() ? toNumber(technical.max) : null,
    combined_score: toNumber(combined.score),
    combined_max: combined.score.trim() ? toNumber(combined.max) : null,
    winner: asksWinner ? winner.trim() || null : null
  });
  const problem = outcomeDetailsProblem(details);

  const confirm = async () => {
    if (!outcome || problem || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onConfirm(outcome, details);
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
      title={editing ? 'Scores and winner' : 'What was the result?'}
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
          <Button variant="primary" onClick={() => void confirm()} disabled={saving || !outcome || Boolean(problem)}>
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
        <ScoreFields
          label="Technical"
          value={technical}
          invalid={Boolean(problem?.startsWith('Technical'))}
          onChange={setTechnical}
        />
        <ScoreFields
          label="Combined"
          value={combined}
          invalid={Boolean(problem?.startsWith('Combined'))}
          onChange={setCombined}
        />
        {problem && <p className="text-danger">{problem}</p>}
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
