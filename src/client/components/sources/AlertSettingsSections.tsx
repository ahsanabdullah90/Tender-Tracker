/** Settings sections for Windows tray notifications (Upgrade 4.3) and the USD → PKR bid value rate (Upgrade 4.2). */
import { useState } from 'react';
import { Button, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { DataSection, Field, StorageSummary } from './shared';
import { asErrorLike } from '../../../shared/errors.js';

interface SettingsSectionProps {
  storage: StorageSummary | null;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
}

export function ToastAlertsSection({ storage, onMessage, onReload }: SettingsSectionProps) {
  // Draft is null until the operator edits, so the form follows the server value without an effect.
  const [toastDraft, setToastDraft] = useState<{ enabled: boolean; minMatchScore: string } | null>(null);
  const toastForm = toastDraft ?? {
    enabled: storage?.toast_alerts?.enabled ?? true,
    minMatchScore: String(storage?.toast_alerts?.minMatchScore ?? 80)
  };
  const [toastSaving, setToastSaving] = useState(false);

  const save = async () => {
    const score = Number(toastForm.minMatchScore);
    if (!Number.isInteger(score) || score < 50 || score > 100) {
      onMessage('Minimum match score must be a whole number between 50 and 100.');
      return;
    }
    setToastSaving(true);
    try {
      await apiMutate('/api/system/toast-alerts', 'POST', { enabled: toastForm.enabled, minMatchScore: score });
      setToastDraft(null);
      onMessage('Desktop notification settings saved.');
      void onReload();
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught)?.message || 'Could not save desktop notification settings.');
    } finally {
      setToastSaving(false);
    }
  };

  return (
    <DataSection
      title="Desktop tray notifications"
      description="The Windows tray icon shows a notification when a scan finds new high-match tenders, a tracked bid closes within 24 hours, or new corrigenda arrive. Each tender is announced once."
    >
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium">
          <input
            type="checkbox"
            checked={toastForm.enabled}
            onChange={e => setToastDraft({ ...toastForm, enabled: e.target.checked })}
            className="h-4 w-4 rounded border-line"
          />
          <span>Show desktop notifications</span>
        </label>
        <Field label="Minimum match score (50–100)">
          <input
            type="number"
            min={50}
            max={100}
            value={toastForm.minMatchScore}
            onChange={e => setToastDraft({ ...toastForm, minMatchScore: e.target.value })}
            className={FIELD_INPUT_CLASS}
          />
        </Field>
        <Button variant="secondary" disabled={toastSaving} onClick={() => void save()}>
          {toastSaving ? 'Saving…' : 'Save notifications'}
        </Button>
      </div>
    </DataSection>
  );
}

export function FxRateSection({ storage, onMessage, onReload }: SettingsSectionProps) {
  // Draft is null until the operator edits, so the field follows the server value without an effect.
  const [fxDraft, setFxRate] = useState<string | null>(null);
  const fxRate = fxDraft ?? String(storage?.usd_to_pkr_rate ?? 278);
  const [fxSaving, setFxSaving] = useState(false);

  const save = async () => {
    const rate = Number(fxRate);
    if (!Number.isFinite(rate) || rate < 1 || rate > 10000) {
      onMessage('USD → PKR rate must be between 1 and 10000.');
      return;
    }
    setFxSaving(true);
    try {
      await apiMutate('/api/system/fx-rate', 'POST', { usdToPkrRate: rate });
      onMessage(`USD → PKR rate saved (${rate}).`);
      setFxRate(null);
      void onReload();
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught)?.message || 'Could not save the USD → PKR rate.');
    } finally {
      setFxSaving(false);
    }
  };

  return (
    <DataSection
      title="Bid value currency"
      description="Pipeline Analytics converts USD estimates (UNDP, World Bank, ADB) to approximate PKR at this rate."
    >
      <div className="flex flex-wrap items-end gap-3">
        <Field label="USD → PKR rate">
          <input
            type="number"
            min={1}
            max={10000}
            step="0.01"
            value={fxRate}
            onChange={e => setFxRate(e.target.value)}
            className={FIELD_INPUT_CLASS}
          />
        </Field>
        <Button variant="secondary" disabled={fxSaving} onClick={() => void save()}>
          {fxSaving ? 'Saving…' : 'Save rate'}
        </Button>
      </div>
    </DataSection>
  );
}
