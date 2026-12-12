import { useEffect, useState } from 'react';
import { FIT_MAX_MONTHLY_CAP_USD, FIT_PROFILE_MAX_CHARS, type TenderFitStatus } from '../../../shared/tenderFit';
import { Button, FIELD_INPUT_CLASS, errorMessageOf } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { FitDisagreementsPanel } from './FitDisagreementsPanel';
import { DataSection, Field } from './shared';

interface TenderFitSectionProps {
  /** From the storage summary; the fields stay disabled until it has loaded. */
  status: TenderFitStatus | undefined;
  onChange: (status: TenderFitStatus) => void;
  onMessage: (msg: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  className?: string;
}

/** One line saying whether the check can run now, and why not. */
function stateLine(status: TenderFitStatus): string {
  if (status.state === 'off') return 'Switched off. Turn on "Tender Fit Check" in the feature list above.';
  if (status.state === 'not_connected') return 'Not running: connect its AI in Connections above.';
  if (status.monthSpendUsd >= status.monthlyCapUsd) return 'Paused: this month’s budget is used.';
  if (!status.pending) return 'Up to date.';
  if (status.runsNow) return `${status.pending} waiting; they are checked now.`;
  return `${status.pending} waiting; they are checked from ${status.nextOffPeakLabel ?? 'the next scheduled window'}.`;
}

function lastRunLine(status: TenderFitStatus): string | null {
  const run = status.lastRun;
  if (!run) return null;
  const at = new Date(run.at).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Karachi'
  });
  const done = `Last run ${at}: ${run.checked} checked, ${run.movedToReview} moved to Review, ${run.broughtBack} brought back.`;
  return run.error ? `${done} It stopped early: ${run.error}` : done;
}

/** Settings & data > AI Tools: the AI tender fit check's line-of-work text, budget and status (MATCH-10). */
export function TenderFitSection({ status, onChange, onMessage, onDirtyChange, className }: TenderFitSectionProps) {
  // Only what the operator has typed; everything else shows what is saved.
  const [draft, setDraft] = useState<{ profile?: string; cap?: string }>({});
  const [busy, setBusy] = useState<'save' | 'recheck' | null>(null);
  const profile = draft.profile ?? status?.profile ?? '';
  const cap = draft.cap ?? (status ? String(status.monthlyCapUsd) : '');
  const dirty = Boolean(status) && (profile !== status?.profile || cap !== String(status?.monthlyCapUsd));

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const save = async () => {
    const monthlyCapUsd = Number(cap);
    if (!cap.trim() || !(monthlyCapUsd >= 0 && monthlyCapUsd <= FIT_MAX_MONTHLY_CAP_USD)) {
      onMessage(`Monthly budget must be between 0 and ${FIT_MAX_MONTHLY_CAP_USD} dollars.`);
      return;
    }
    setBusy('save');
    try {
      onChange(await apiMutate<TenderFitStatus>('/api/ai/fit', 'PUT', { profile, monthlyCapUsd }));
      setDraft({});
      onMessage('Tender fit check saved.');
    } catch (err) {
      onMessage(errorMessageOf(err, 'Could not save the tender fit check.'));
    } finally {
      setBusy(null);
    }
  };

  const recheck = async () => {
    setBusy('recheck');
    try {
      const next = await apiMutate<TenderFitStatus>('/api/ai/fit/recheck', 'POST', {});
      onChange(next);
      onMessage(`${next.pending} tenders will be checked again.`);
    } catch (err) {
      onMessage(errorMessageOf(err, 'Could not start the re-check.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <DataSection
      title="Tender fit check"
      description={`AI scores each open and filtered-out tender against your line of work. Low scores go to the Inbox's Review tab; good filtered-out ones come back.${status ? ` Uses: ${status.engineLabel}.` : ''}`}
      className={className}
    >
      <div className="space-y-3" data-testid="tender-fit-section">
        <Field
          label="Our line of work"
          hint="This text is sent to the chosen AI with public tender details. Leave out anything private. Clear it and save to restore the starting text."
        >
          <textarea
            rows={7}
            maxLength={FIT_PROFILE_MAX_CHARS}
            value={profile}
            onChange={e => setDraft(d => ({ ...d, profile: e.target.value }))}
            disabled={!status}
            className={`${FIELD_INPUT_CLASS} h-auto py-2`}
          />
        </Field>
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-44">
            <Field label="Monthly budget (US$)">
              <input
                type="number"
                min={0}
                max={FIT_MAX_MONTHLY_CAP_USD}
                step={0.5}
                value={cap}
                onChange={e => setDraft(d => ({ ...d, cap: e.target.value }))}
                disabled={!status}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
          </div>
          <Button variant="primary" disabled={!dirty || busy !== null} onClick={() => void save()}>
            {busy === 'save' ? 'Saving…' : 'Save fit check'}
          </Button>
          <Button disabled={!status || dirty || busy !== null} onClick={() => void recheck()}>
            {busy === 'recheck' ? 'Starting…' : 'Re-check open tenders'}
          </Button>
        </div>
        {status && (
          <div className="space-y-1 text-xs text-ink-muted" aria-live="polite">
            <div>{stateLine(status)}</div>
            <div>
              Spent this month: US${status.monthSpendUsd.toFixed(2)} of US${status.monthlyCapUsd.toFixed(2)}. In Review:{' '}
              {status.reviewCount}. Model: {status.model}.
            </div>
            {lastRunLine(status) && <div>{lastRunLine(status)}</div>}
          </div>
        )}
        {status && <FitDisagreementsPanel refreshKey={status.lastRun?.at ?? status.reviewCount} />}
      </div>
    </DataSection>
  );
}
