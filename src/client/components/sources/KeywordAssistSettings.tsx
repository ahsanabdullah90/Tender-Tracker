import { Button, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { Field, StorageSummary } from './shared';
import { useSettingsForm } from './useSettingsForm';

interface KeywordAssistSettingsProps {
  budgets: StorageSummary['ingest_budgets'] | undefined;
  /** At least one AI connection that keyword suggestions can use is connected. */
  aiConnected: boolean;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

/**
 * Settings → AI Tools → Keyword suggestions: daily limit and today's usage for the Keywords tab's
 * AI suggestions. Values travel with the ingest budgets (`GET /api/storage` → `ingest_budgets`,
 * saved via `POST /api/system/ingest-budgets`).
 */
export function KeywordAssistSettings({
  budgets,
  aiConnected,
  onMessage,
  onReload,
  onDirtyChange
}: KeywordAssistSettingsProps) {
  const {
    form,
    set: setForm,
    dirty,
    saving,
    disabled,
    submit
  } = useSettingsForm({
    saved: { callsPerDay: budgets?.keywordCallsPerDay ?? 30 },
    enabled: Boolean(budgets),
    validate: f =>
      !Number.isFinite(f.callsPerDay) || f.callsPerDay < 0 || f.callsPerDay > 500
        ? 'Keyword suggestions per day must be between 0 and 500.'
        : null,
    save: f => apiMutate('/api/system/ingest-budgets', 'POST', { keywordCallsPerDay: Math.round(f.callsPerDay) }),
    successMessage: 'Keyword suggestion settings saved.',
    failureMessage: 'Could not save keyword suggestion settings.',
    onMessage,
    onReload,
    onDirtyChange
  });
  return (
    <div data-testid="keyword-assist-settings" className="space-y-2">
      <div className="text-sm font-semibold">Keyword suggestions</div>
      <p className="text-xs text-ink-muted">
        Adds "Suggest words", "Catch missed tenders", "Suggest ignore words" and "Start from a sentence" to the Keywords
        tab, using the AI chosen for AI Keyword Suggestions. One call per click; asking again with the same words reuses
        the saved answer for 30 days. Only domain names, your words, an optional starter sentence and public tender
        titles are sent. Turn this feature on or off in Which AI each feature uses above.
      </p>
      {budgets?.keywordCallsPerDay !== undefined && (
        <div className="text-xs text-ink-muted">
          Suggestions used today:{' '}
          <span className="font-mono font-semibold text-ink">
            {budgets.dailyKeywordUsed ?? 0} / {budgets.keywordCallsPerDay}
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-48">
          <Field label="Suggestions per day">
            <input
              type="number"
              min={0}
              max={500}
              value={form.callsPerDay}
              disabled={disabled}
              onChange={e => {
                const parsed = e.target.value === '' ? 0 : parseInt(e.target.value, 10);
                setForm(f => ({ ...f, callsPerDay: Number.isNaN(parsed) ? 0 : parsed }));
              }}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
        </div>
        <Button disabled={saving || !dirty} onClick={() => void submit()}>
          {saving ? 'Saving…' : 'Save keyword settings'}
        </Button>
      </div>
      {!aiConnected && (
        <p className="text-xs text-ink-muted">Connect an AI in Connections above to turn suggestions on.</p>
      )}
    </div>
  );
}
