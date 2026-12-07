import { useEffect, useState } from 'react';
import type { AiUsageSummary } from '../../../shared/aiUsageTypes';
import { asErrorLike } from '../../../shared/errors.js';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { DataSection, Field, StorageSummary } from './shared';

interface AiUsageSectionProps {
  usage: AiUsageSummary | undefined;
  budgets: StorageSummary['ingest_budgets'] | undefined;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

function formatUsd(amount: number | undefined): string {
  const n = typeof amount === 'number' && Number.isFinite(amount) ? amount : 0;
  return `$${n.toFixed(4)}`;
}

/** Settings → AI → Token Usage, Prompt Cache & Automation Guardrails (Phases 3–4). */
export function AiUsageSection({ usage, budgets, onMessage, onReload, onDirtyChange }: AiUsageSectionProps) {
  const [form, setForm] = useState({
    dailySpendCapUsd: 0,
    offPeakBatchOnly: false,
    autoPrepareOnTrack: false
  });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (dirty || !budgets) return;
    // oxlint-disable-next-line react/set-state-in-effect -- syncs clean form state from server settings
    setForm({
      dailySpendCapUsd: budgets.dailySpendCapUsd ?? 0,
      offPeakBatchOnly: Boolean(budgets.offPeakBatchOnly),
      autoPrepareOnTrack: Boolean(budgets.autoPrepareOnTrack)
    });
  }, [budgets, dirty]);

  const saveGuardrails = async () => {
    if (!Number.isFinite(form.dailySpendCapUsd) || form.dailySpendCapUsd < 0 || form.dailySpendCapUsd > 1000) {
      onMessage('Daily AI spend cap must be between $0 (unlimited) and $1,000.');
      return;
    }
    setSaving(true);
    try {
      await apiMutate('/api/system/ingest-budgets', 'POST', {
        dailySpendCapUsd: Number(form.dailySpendCapUsd.toFixed(2)),
        offPeakBatchOnly: form.offPeakBatchOnly,
        autoPrepareOnTrack: form.autoPrepareOnTrack
      });
      setDirty(false);
      onMessage('AI spend cap and automation settings saved.');
      void onReload();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not save AI spend & automation settings.');
    } finally {
      setSaving(false);
    }
  };

  const today = usage?.today;
  const period = usage?.period;
  const capUsd = budgets?.dailySpendCapUsd ?? 0;
  const todaySpend = today?.estimatedCostUsd ?? budgets?.dailySpendUsd ?? 0;
  const capReached = capUsd > 0 && todaySpend >= capUsd;

  return (
    <DataSection
      title="AI usage telemetry, prompt cache & automation"
      description="Tracks tokens, DeepSeek prompt-cache hits, estimated USD spend, daily spend caps, off-peak scheduling (16:30–00:30 UTC / 21:30–05:30 PKT), and automatic bid preparation."
    >
      <div data-testid="ai-usage-section" className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-line bg-surface p-3">
            <div className="text-xs text-ink-muted">Today&apos;s estimated spend</div>
            <div className="mt-1 flex items-center gap-2 font-mono text-base font-semibold text-ink">
              <span>{formatUsd(todaySpend)}</span>
              {capUsd > 0 && (
                <Chip tone={capReached ? 'danger' : 'ok'}>
                  {capReached ? `Cap $${capUsd.toFixed(2)} hit` : `/ $${capUsd.toFixed(2)}`}
                </Chip>
              )}
            </div>
            <div className="mt-0.5 text-xs text-ink-muted">{today?.calls ?? 0} call(s) today</div>
          </div>

          <div className="rounded-lg border border-line bg-surface p-3">
            <div className="text-xs text-ink-muted">Today&apos;s cache hit rate</div>
            <div className="mt-1 font-mono text-base font-semibold text-ink">
              {(today?.cacheHitRatePct ?? 0).toFixed(1)}%
            </div>
            <div className="mt-0.5 text-xs text-ink-muted">
              {(today?.cacheHitTokens ?? 0).toLocaleString()} / {(today?.promptTokens ?? 0).toLocaleString()} prompt
              tokens
            </div>
          </div>

          <div className="rounded-lg border border-line bg-surface p-3">
            <div className="text-xs text-ink-muted">Last {usage?.days ?? 30} days spend</div>
            <div className="mt-1 font-mono text-base font-semibold text-ink">{formatUsd(period?.estimatedCostUsd)}</div>
            <div className="mt-0.5 text-xs text-ink-muted">
              {period?.calls ?? 0} call(s) · {(period?.cacheHitRatePct ?? 0).toFixed(1)}% cache hit
            </div>
          </div>

          <div className="rounded-lg border border-line bg-surface p-3">
            <div className="text-xs text-ink-muted">DeepSeek off-peak window</div>
            <div className="mt-1">
              <Chip tone={budgets?.isOffPeakNow ? 'ok' : 'neutral'}>
                {budgets?.isOffPeakNow ? 'Off-peak active (50% off)' : 'Peak hours'}
              </Chip>
            </div>
            <div className="mt-1 text-xs text-ink-muted">21:30–05:30 PKT daily</div>
          </div>
        </div>

        {usage && usage.byTool.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-ink">Last {usage.days} days by tool</div>
            <div className="divide-y divide-line rounded-lg border border-line bg-surface text-xs">
              {usage.byTool.slice(0, 6).map(item => (
                <div key={item.toolId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="font-mono font-medium text-ink">{item.toolId}</span>
                  <div className="flex flex-wrap items-center gap-3 font-mono text-ink-muted">
                    <span>{item.calls} calls</span>
                    <span>{(item.promptTokens + item.completionTokens).toLocaleString()} tok</span>
                    <span>{item.cacheHitTokens.toLocaleString()} cached</span>
                    <span className="font-semibold text-ink">{formatUsd(item.estimatedCostUsd)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-3">
          <Field label="Daily spend cap (USD, 0 = unlimited)">
            <input
              type="number"
              min={0}
              max={1000}
              step={0.05}
              value={form.dailySpendCapUsd}
              onChange={e => {
                const parsed = parseFloat(e.target.value);
                setDirty(true);
                setForm(f => ({ ...f, dailySpendCapUsd: Number.isNaN(parsed) ? 0 : parsed }));
              }}
              className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
            />
          </Field>

          <label className="flex cursor-pointer items-start gap-2 pt-5 text-xs text-ink">
            <input
              type="checkbox"
              checked={form.offPeakBatchOnly}
              onChange={e => {
                setDirty(true);
                setForm(f => ({ ...f, offPeakBatchOnly: e.target.checked }));
              }}
              className="mt-0.5"
            />
            <span>Defer batch AI (Worth-a-Look &amp; background Auto-Brief) to DeepSeek off-peak hours</span>
          </label>

          <label className="flex cursor-pointer items-start gap-2 pt-5 text-xs text-ink">
            <input
              type="checkbox"
              checked={form.autoPrepareOnTrack}
              onChange={e => {
                setDirty(true);
                setForm(f => ({ ...f, autoPrepareOnTrack: e.target.checked }));
              }}
              className="mt-0.5"
            />
            <span>Auto-prepare bid workspace (gaps, forms &amp; Pack 1) when tracking a tender</span>
          </label>
        </div>

        <Button variant="primary" disabled={saving || !dirty} onClick={() => void saveGuardrails()}>
          {saving ? 'Saving…' : 'Save spend & automation'}
        </Button>
      </div>
    </DataSection>
  );
}
