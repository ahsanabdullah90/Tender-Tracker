import { useEffect, useState } from 'react';
import { asErrorLike } from '../../../shared/errors.js';
import { Button, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { DataSection, Field, StorageSummary } from './shared';

interface IngestBudgetsSectionProps {
  budgets: StorageSummary['ingest_budgets'] | undefined;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

interface BudgetsForm {
  upfrontTimeBudgetSec: number;
  maxFileMb: number;
  visionCallsPerScan: number;
  visionCallsPerDay: number;
  aiTextCallsPerDay: number;
}

/** Settings → AI → Document download and vision budgets form and live daily counters. */
export function IngestBudgetsSection({ budgets, onMessage, onReload, onDirtyChange }: IngestBudgetsSectionProps) {
  const saved: BudgetsForm = {
    upfrontTimeBudgetSec: budgets?.upfrontTimeBudgetSec ?? 300,
    maxFileMb: budgets?.maxFileMb ?? 25,
    visionCallsPerScan: budgets?.visionCallsPerScan ?? 20,
    visionCallsPerDay: budgets?.visionCallsPerDay ?? 100,
    aiTextCallsPerDay: budgets?.aiTextCallsPerDay ?? 150
  };
  // `null` shows the saved values; an object is an unsaved edit.
  const [draft, setDraft] = useState<BudgetsForm | null>(null);
  const budgetsForm = draft ?? saved;
  const setBudgetsForm = (update: (f: BudgetsForm) => BudgetsForm) => setDraft(update(budgetsForm));
  const dirty =
    Boolean(budgets) &&
    draft !== null &&
    (draft.upfrontTimeBudgetSec !== saved.upfrontTimeBudgetSec ||
      draft.maxFileMb !== saved.maxFileMb ||
      draft.visionCallsPerScan !== saved.visionCallsPerScan ||
      draft.visionCallsPerDay !== saved.visionCallsPerDay ||
      draft.aiTextCallsPerDay !== saved.aiTextCallsPerDay);
  const [budgetsSaving, setBudgetsSaving] = useState(false);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const saveBudgets = async () => {
    const vals = [
      { n: budgetsForm.upfrontTimeBudgetSec, min: 0, max: 3600, label: 'Upfront scan budget' },
      { n: budgetsForm.maxFileMb, min: 1, max: 200, label: 'Max file size' },
      { n: budgetsForm.visionCallsPerScan, min: 0, max: 500, label: 'Vision calls per scan' },
      { n: budgetsForm.visionCallsPerDay, min: 0, max: 5000, label: 'Vision calls per day' },
      { n: budgetsForm.aiTextCallsPerDay, min: 0, max: 5000, label: 'AI-text calls per day' }
    ];
    const bad = vals.find(v => !Number.isFinite(v.n) || v.n < v.min || v.n > v.max);
    if (bad) {
      onMessage(`${bad.label} must be between ${bad.min} and ${bad.max}.`);
      return;
    }
    setBudgetsSaving(true);
    try {
      await apiMutate('/api/system/ingest-budgets', 'POST', budgetsForm);
      onMessage('Document ingest budgets saved.');
      await onReload();
      setDraft(null);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not save ingest budgets.');
    } finally {
      setBudgetsSaving(false);
    }
  };

  return (
    <DataSection
      title="Document download and vision budgets"
      description="Controls how long scans spend fetching documents upfront, maximum file size, and Vision OCR / AI-text caps per scan and per day."
    >
      <div className="space-y-3">
        {budgets && (
          <div className="flex flex-wrap gap-4 text-xs text-ink-muted">
            <div>
              Daily Vision usage today:{' '}
              <span className="font-mono font-semibold text-ink">
                {budgets.dailyVisionUsed} / {budgets.visionCallsPerDay}
              </span>{' '}
              calls
            </div>
            <div>
              Daily AI-text usage today:{' '}
              <span className="font-mono font-semibold text-ink">
                {budgets.dailyAiTextUsed ?? 0} / {budgets.aiTextCallsPerDay ?? 150}
              </span>{' '}
              calls
            </div>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Upfront scan budget (sec)">
            <input
              type="number"
              min={0}
              max={3600}
              value={budgetsForm.upfrontTimeBudgetSec}
              onChange={e => setBudgetsForm(f => ({ ...f, upfrontTimeBudgetSec: Number(e.target.value) }))}
              disabled={!budgets}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Max file size (MB)">
            <input
              type="number"
              min={1}
              max={200}
              value={budgetsForm.maxFileMb}
              onChange={e => setBudgetsForm(f => ({ ...f, maxFileMb: Number(e.target.value) }))}
              disabled={!budgets}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Vision calls per scan">
            <input
              type="number"
              min={0}
              max={500}
              value={budgetsForm.visionCallsPerScan}
              onChange={e => setBudgetsForm(f => ({ ...f, visionCallsPerScan: Number(e.target.value) }))}
              disabled={!budgets}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Vision calls per day">
            <input
              type="number"
              min={0}
              max={5000}
              value={budgetsForm.visionCallsPerDay}
              onChange={e => setBudgetsForm(f => ({ ...f, visionCallsPerDay: Number(e.target.value) }))}
              disabled={!budgets}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="AI-text calls per day">
            <input
              type="number"
              min={0}
              max={5000}
              value={budgetsForm.aiTextCallsPerDay}
              onChange={e => setBudgetsForm(f => ({ ...f, aiTextCallsPerDay: Number(e.target.value) }))}
              disabled={!budgets}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
        </div>
        <Button variant="primary" disabled={budgetsSaving || !budgets || !dirty} onClick={() => void saveBudgets()}>
          {budgetsSaving ? 'Saving…' : 'Save budgets'}
        </Button>
      </div>
    </DataSection>
  );
}
