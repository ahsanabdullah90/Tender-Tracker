import { useEffect, useState } from 'react';
import { Button, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { Field, StorageSummary } from './shared';
import { asErrorLike } from '../../../shared/errors.js';

interface KeywordAssistSettingsProps {
  budgets: StorageSummary['ingest_budgets'] | undefined;
  geminiConfigured: boolean;
  textAiConfigured?: boolean;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

/**
 * Settings → AI → Keyword suggestions: on/off switch, daily limit and today's usage for the
 * Keywords tab's AI suggestions (Text AI or Gemini). Values travel with the ingest budgets
 * (`GET /api/storage` → `ingest_budgets`, saved via `POST /api/system/ingest-budgets`).
 */
export function KeywordAssistSettings({
  budgets,
  geminiConfigured,
  textAiConfigured = false,
  onMessage,
  onReload,
  onDirtyChange
}: KeywordAssistSettingsProps) {
  const [form, setForm] = useState({ enabled: true, callsPerDay: 30 });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (dirty || !budgets) return;
    // oxlint-disable-next-line react/set-state-in-effect -- re-seeds the editable form from server data only while it is clean
    setForm({
      enabled: budgets.keywordAssistEnabled ?? true,
      callsPerDay: budgets.keywordCallsPerDay ?? 30
    });
  }, [budgets, dirty]);

  const save = async () => {
    if (!Number.isFinite(form.callsPerDay) || form.callsPerDay < 0 || form.callsPerDay > 500) {
      onMessage('Keyword suggestions per day must be between 0 and 500.');
      return;
    }
    setSaving(true);
    try {
      await apiMutate('/api/system/ingest-budgets', 'POST', {
        keywordAssistEnabled: form.enabled,
        keywordCallsPerDay: Math.round(form.callsPerDay)
      });
      setDirty(false);
      onMessage('Keyword suggestion settings saved.');
      void onReload();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not save keyword suggestion settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="keyword-assist-settings" className="space-y-2 border-t border-line pt-3">
      <div className="text-sm font-semibold">Keyword suggestions</div>
      <p className="text-xs text-ink-muted">
        Adds "Suggest words", "Catch missed tenders", "Suggest ignore words" and "Start from a sentence" to the Keywords
        tab using your assigned Text AI model (or Gemini Flash-Lite fallback). One call per click; asking again with the
        same words reuses the saved answer for 30 days. Only domain names, your words, an optional starter sentence and
        public tender titles are sent.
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
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={e => {
              setDirty(true);
              setForm(f => ({ ...f, enabled: e.target.checked }));
            }}
          />
          Use AI for keyword suggestions
        </label>
        <div className="w-48">
          <Field label="Suggestions per day">
            <input
              type="number"
              min={0}
              max={500}
              value={form.callsPerDay}
              onChange={e => {
                const parsed = e.target.value === '' ? 0 : parseInt(e.target.value, 10);
                setDirty(true);
                setForm(f => ({ ...f, callsPerDay: Number.isNaN(parsed) ? 0 : parsed }));
              }}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
        </div>
        <Button disabled={saving || !dirty} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save keyword settings'}
        </Button>
      </div>
      {!geminiConfigured && !textAiConfigured && (
        <p className="text-xs text-ink-muted">Add a Text AI or Gemini API key above to turn suggestions on.</p>
      )}
    </div>
  );
}
