import { useCallback, useEffect, useState } from 'react';
import { FIELD_INPUT_CLASS } from '../../ui';
import { Notice } from '../../ui/panels';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { asErrorLike } from '../../../shared/errors.js';
import { DataSection, Field } from './shared';

interface SchedulePowerResponse {
  autoStartEnabled: boolean;
  autoStartTime: string;
  autoCloseEnabled: boolean;
  autoCloseTime: string;
  taskSync?: {
    attempted: boolean;
    registered?: boolean;
    ok: boolean;
    warning?: string;
  };
}

const DEFAULT_SCHEDULE: SchedulePowerResponse = {
  autoStartEnabled: false,
  autoStartTime: '08:30',
  autoCloseEnabled: false,
  autoCloseTime: '20:00'
};

const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Settings & Data → General: PC-local auto-start and auto-close schedules in PKT (R-3b / G-22). */
export function GeneralSettingsSection({
  active = true,
  onMessage
}: {
  active?: boolean;
  onMessage: (msg: string) => void;
}) {
  const [settings, setSettings] = useState<SchedulePowerResponse>(DEFAULT_SCHEDULE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [taskWarning, setTaskWarning] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiJson<SchedulePowerResponse>('/api/system/schedule-power');
      if (data && typeof data === 'object' && typeof data.autoStartTime === 'string') {
        setSettings({
          autoStartEnabled: Boolean(data.autoStartEnabled),
          autoStartTime: TIME_HHMM_RE.test(data.autoStartTime) ? data.autoStartTime : DEFAULT_SCHEDULE.autoStartTime,
          autoCloseEnabled: Boolean(data.autoCloseEnabled),
          autoCloseTime: TIME_HHMM_RE.test(data.autoCloseTime) ? data.autoCloseTime : DEFAULT_SCHEDULE.autoCloseTime
        });
      }
    } catch {
      /* keep defaults if initial fetch fails */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void load();
  }, [active, load]);

  const update = async (patch: Partial<SchedulePowerResponse>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    setSaving(true);
    setTaskWarning(null);
    try {
      const res = await apiMutate<SchedulePowerResponse>('/api/system/schedule-power', 'PUT', {
        autoStartEnabled: next.autoStartEnabled,
        autoStartTime: next.autoStartTime,
        autoCloseEnabled: next.autoCloseEnabled,
        autoCloseTime: next.autoCloseTime
      });
      if (res && typeof res === 'object' && typeof res.autoStartTime === 'string') {
        setSettings({
          autoStartEnabled: Boolean(res.autoStartEnabled),
          autoStartTime: res.autoStartTime,
          autoCloseEnabled: Boolean(res.autoCloseEnabled),
          autoCloseTime: res.autoCloseTime
        });
      }
      if (res?.taskSync?.warning) {
        setTaskWarning(res.taskSync.warning);
        onMessage(res.taskSync.warning);
      } else {
        onMessage('General schedule saved for this PC.');
      }
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught)?.message || 'Could not save general schedule settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <DataSection
      title="General"
      description="Schedule when Tender Tracker starts and closes automatically on this PC. These settings stay on this PC and do not overwrite your other computer during OneDrive sync."
    >
      <div className="space-y-5">
        {taskWarning && (
          <Notice tone="warn" onDismiss={() => setTaskWarning(null)}>
            {taskWarning}
          </Notice>
        )}

        <div className="rounded-xl border border-line bg-surface-2/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={settings.autoStartEnabled}
                  disabled={loading || saving}
                  onChange={e => void update({ autoStartEnabled: e.target.checked })}
                  className="h-4 w-4 rounded border-line"
                />
                <span>Auto start app</span>
              </label>
              <p className="text-xs text-ink-muted">
                Starts Tender Tracker in the Windows system tray at the chosen PKT time using Windows Task Scheduler.
              </p>
            </div>
            <Field label="Start time (PKT)">
              <input
                type="time"
                aria-label="Auto start time (PKT)"
                value={settings.autoStartTime}
                disabled={loading || saving || !settings.autoStartEnabled}
                onChange={e => {
                  const val = e.target.value;
                  if (TIME_HHMM_RE.test(val)) void update({ autoStartTime: val });
                }}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
          </div>
        </div>

        <div className="rounded-xl border border-line bg-surface-2/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={settings.autoCloseEnabled}
                  disabled={loading || saving}
                  onChange={e => void update({ autoCloseEnabled: e.target.checked })}
                  className="h-4 w-4 rounded border-line"
                />
                <span>Auto close app</span>
              </label>
              <p className="text-xs text-ink-muted">
                Closes Tender Tracker only, not Windows; waits up to 15 minutes if a scan, sync or backup is running.
              </p>
            </div>
            <Field label="Close time (PKT)">
              <input
                type="time"
                aria-label="Auto close time (PKT)"
                value={settings.autoCloseTime}
                disabled={loading || saving || !settings.autoCloseEnabled}
                onChange={e => {
                  const val = e.target.value;
                  if (TIME_HHMM_RE.test(val)) void update({ autoCloseTime: val });
                }}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
          </div>
        </div>
      </div>
    </DataSection>
  );
}
