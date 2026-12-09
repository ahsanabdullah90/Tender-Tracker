import { useEffect, useState } from 'react';
import {
  DEEPSEEK_V4_OFFPEAK_WINDOWS_PKT,
  type AiProcessingWindow,
  type AiProcessingWindowMode
} from '../../../shared/aiSchedule';
import { asErrorLike } from '../../../shared/errors.js';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { DataSection, Field, StorageSummary } from './shared';

interface AiProcessingWindowsSectionProps {
  budgets: StorageSummary['ingest_budgets'] | undefined;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

const PKT_DAYS: ReadonlyArray<{ value: number; short: string }> = [
  { value: 0, short: 'Sun' },
  { value: 1, short: 'Mon' },
  { value: 2, short: 'Tue' },
  { value: 3, short: 'Wed' },
  { value: 4, short: 'Thu' },
  { value: 5, short: 'Fri' },
  { value: 6, short: 'Sat' }
];

function cloneWindows(list: readonly AiProcessingWindow[]): AiProcessingWindow[] {
  return list.map(w => ({ ...w, days: [...w.days] }));
}

function sameWindows(a: readonly AiProcessingWindow[], b: readonly AiProcessingWindow[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((w, i) => {
    const o = b[i];
    return (
      w.id === o.id &&
      w.label === o.label &&
      w.startPkt === o.startPkt &&
      w.endPkt === o.endPkt &&
      w.days.length === o.days.length &&
      w.days.every((d, j) => d === o.days[j])
    );
  });
}

/** Settings → AI → Scheduled processing windows (24/7, DeepSeek 50% off-peak, or custom PKT schedule). */
export function AiProcessingWindowsSection({
  budgets,
  onMessage,
  onReload,
  onDirtyChange
}: AiProcessingWindowsSectionProps) {
  const savedMode: AiProcessingWindowMode =
    budgets?.processingWindowMode ?? (budgets?.offPeakBatchOnly === false ? 'always' : 'deepseek_offpeak');
  const savedWindows = budgets?.processingWindows ?? [];
  // `null` shows the saved values; an object is an unsaved edit.
  const [draft, setDraft] = useState<{ mode: AiProcessingWindowMode; windows: AiProcessingWindow[] } | null>(null);
  const mode = draft?.mode ?? savedMode;
  const windows = draft?.windows ?? savedWindows;
  const dirty =
    Boolean(budgets) &&
    draft !== null &&
    (mode !== savedMode || (mode === 'custom' && !sameWindows(windows, savedWindows)));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const setDraftForm = (
    update: (cur: { mode: AiProcessingWindowMode; windows: AiProcessingWindow[] }) => {
      mode: AiProcessingWindowMode;
      windows: AiProcessingWindow[];
    }
  ) => {
    setDraft(update({ mode, windows: cloneWindows(windows) }));
  };

  const updateWindow = (idx: number, patch: Partial<AiProcessingWindow>) => {
    setDraftForm(cur => ({
      ...cur,
      windows: cur.windows.map((w, i) => (i === idx ? { ...w, ...patch } : w))
    }));
  };

  const toggleDay = (idx: number, day: number) => {
    setDraftForm(cur => ({
      ...cur,
      windows: cur.windows.map((w, i) => {
        if (i !== idx) return w;
        const exists = w.days.includes(day);
        const nextDays = exists ? w.days.filter(d => d !== day) : [...w.days, day].sort((a, b) => a - b);
        return { ...w, days: nextDays.length > 0 ? nextDays : w.days };
      })
    }));
  };

  const addWindow = () => {
    if (windows.length >= 6) return;
    setDraftForm(cur => ({
      ...cur,
      windows: [
        ...cur.windows,
        {
          id: `win-${Date.now().toString(36)}`,
          label: `Window ${cur.windows.length + 1}`,
          days: [1, 2, 3, 4, 5],
          startPkt: '15:00',
          endPkt: '06:00'
        }
      ]
    }));
  };

  const removeWindow = (idx: number) => {
    setDraftForm(cur => ({
      ...cur,
      windows: cur.windows.filter((_, i) => i !== idx)
    }));
  };

  const loadOffPeakTemplate = () => {
    setDraft({
      mode: 'custom',
      windows: cloneWindows(DEEPSEEK_V4_OFFPEAK_WINDOWS_PKT)
    });
  };

  const saveSchedule = async () => {
    if (mode === 'custom' && windows.length === 0) {
      onMessage('Add at least one PKT time window for custom scheduling (or choose Run anytime / DeepSeek off-peak).');
      return;
    }
    setSaving(true);
    try {
      await apiMutate('/api/system/ingest-budgets', 'POST', {
        processingWindowMode: mode,
        processingWindows: windows
      });
      onMessage('AI processing schedule saved.');
      await onReload();
      setDraft(null);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not save AI processing windows.');
    } finally {
      setSaving(false);
    }
  };

  const isOffPeakNow = Boolean(budgets?.isOffPeakNow);
  const windowOpenNow = budgets?.isProcessingWindowOpen ?? true;
  const nextLabel = budgets?.nextProcessingWindowLabel;

  return (
    <DataSection
      title="AI processing windows (off-peak & custom schedule)"
      description="Controls when Auto-Brief runs (and when Tender Fit Check runs if you choose Custom PKT schedule or Run anytime). Under DeepSeek 50% off-peak, the fit check runs any time on Claude and only its DeepSeek calls wait for off-peak hours. Manual clicks always run immediately."
    >
      <div data-testid="ai-processing-windows" className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Chip tone={isOffPeakNow ? 'ok' : 'neutral'}>
            {isOffPeakNow ? 'DeepSeek Off-Peak active (50% off)' : 'DeepSeek Peak hours (full rate)'}
          </Chip>
          <Chip tone={windowOpenNow ? 'ok' : 'warn'}>
            {windowOpenNow
              ? 'Processing window open now'
              : `Background AI paused${nextLabel ? ` · opens ${nextLabel}` : ''}`}
          </Chip>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-ink">Background AI schedule mode</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-surface p-3 text-xs">
              <input
                type="radio"
                name="ai-processing-mode"
                value="always"
                checked={mode === 'always'}
                onChange={() => setDraftForm(cur => ({ ...cur, mode: 'always' }))}
                className="mt-0.5"
              />
              <div>
                <div className="font-semibold text-ink">Run anytime (24/7)</div>
                <div className="mt-0.5 text-ink-muted">
                  Process downloads and daily checks immediately as they arrive.
                </div>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-surface p-3 text-xs">
              <input
                type="radio"
                name="ai-processing-mode"
                value="deepseek_offpeak"
                checked={mode === 'deepseek_offpeak'}
                onChange={() => setDraftForm(cur => ({ ...cur, mode: 'deepseek_offpeak' }))}
                className="mt-0.5"
              />
              <div>
                <div className="font-semibold text-ink">DeepSeek 50% off-peak (Recommended)</div>
                <div className="mt-0.5 text-ink-muted">
                  Runs Mon–Fri 09:00–11:00 &amp; 15:00–06:00 PKT + Sat–Sun all day (pauses during Mon–Fri peak
                  06:00–09:00 &amp; 11:00–15:00 PKT).
                </div>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-surface p-3 text-xs">
              <input
                type="radio"
                name="ai-processing-mode"
                value="custom"
                checked={mode === 'custom'}
                onChange={() =>
                  setDraftForm(cur => ({
                    mode: 'custom',
                    windows: cur.windows.length === 0 ? cloneWindows(DEEPSEEK_V4_OFFPEAK_WINDOWS_PKT) : cur.windows
                  }))
                }
                className="mt-0.5"
              />
              <div>
                <div className="font-semibold text-ink">Custom PKT schedule</div>
                <div className="mt-0.5 text-ink-muted">
                  Run background AI only during your chosen PKT days &amp; hours.
                </div>
              </div>
            </label>
          </div>
        </fieldset>

        {mode === 'custom' && (
          <div className="space-y-3 rounded-lg border border-line bg-surface p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-ink">Custom PKT windows ({windows.length}/6)</div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={loadOffPeakTemplate}>
                  Load DeepSeek 50% off-peak template
                </Button>
                <Button size="sm" disabled={windows.length >= 6} onClick={addWindow}>
                  + Add window
                </Button>
              </div>
            </div>

            {windows.length === 0 ? (
              <p className="text-xs text-ink-muted">No custom windows defined yet. Add one or load the template.</p>
            ) : (
              <div className="space-y-2.5">
                {windows.map((win, idx) => (
                  <div
                    key={win.id}
                    data-testid={`custom-ai-window-${idx}`}
                    className="space-y-2 rounded-md border border-line bg-surface-2 p-2.5"
                  >
                    <div className="grid gap-2 sm:grid-cols-4">
                      <div className="sm:col-span-2">
                        <Field label={`Window ${idx + 1} label`}>
                          <input
                            type="text"
                            value={win.label}
                            onChange={e => updateWindow(idx, { label: e.target.value })}
                            placeholder="Night batch"
                            className={FIELD_INPUT_CLASS}
                          />
                        </Field>
                      </div>
                      <Field label="Start (PKT)">
                        <input
                          type="time"
                          value={win.startPkt}
                          onChange={e => updateWindow(idx, { startPkt: e.target.value })}
                          className={`${FIELD_INPUT_CLASS} font-mono`}
                        />
                      </Field>
                      <Field label="End (PKT)">
                        <input
                          type="text"
                          value={win.endPkt}
                          onChange={e => updateWindow(idx, { endPkt: e.target.value })}
                          placeholder="06:00 or 24:00"
                          className={`${FIELD_INPUT_CLASS} font-mono`}
                        />
                      </Field>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap gap-1">
                        {PKT_DAYS.map(d => {
                          const active = win.days.includes(d.value);
                          return (
                            <button
                              key={d.value}
                              type="button"
                              aria-pressed={active}
                              aria-label={`${win.label} ${d.short}`}
                              onClick={() => toggleDay(idx, d.value)}
                              className={`min-h-[24px] cursor-pointer rounded px-2 py-0.5 text-xs font-medium ${
                                active ? 'bg-accent text-accent-ink' : 'border border-line bg-surface text-ink-muted'
                              }`}
                            >
                              {d.short}
                            </button>
                          );
                        })}
                      </div>
                      <Button size="sm" onClick={() => removeWindow(idx)}>
                        Remove
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <Button variant="primary" disabled={saving || !dirty} onClick={() => void saveSchedule()}>
          {saving ? 'Saving…' : 'Save processing windows'}
        </Button>
      </div>
    </DataSection>
  );
}
