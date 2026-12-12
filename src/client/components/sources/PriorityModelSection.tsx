import { useEffect, useState } from 'react';
import { RotateCcw, Sparkles } from 'lucide-react';
import type { PriorityModelStatus } from '../../../shared/priorityModel';
import { Button, Chip, errorMessageOf } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { DataSection } from './shared';

interface PriorityModelSectionProps {
  initialModel?: PriorityModelStatus | null;
  onChanged?: (model: PriorityModelStatus) => void;
  onMessage?: (msg: string) => void;
  className?: string;
}

/** Settings & data > AI Tools: live learned priority weights from Inbox Track/Pass decisions. */
export function PriorityModelSection({ initialModel, onChanged, onMessage, className }: PriorityModelSectionProps) {
  const [localModel, setLocalModel] = useState<PriorityModelStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initialModel !== undefined) return;
    let cancelled = false;
    apiJson<PriorityModelStatus>('/api/system/priority-model')
      .then(res => {
        if (!cancelled && res && typeof res.active === 'boolean' && res.weights) {
          setLocalModel(res);
        }
      })
      .catch(() => {
        /* falls back to loading/unavailable state when mocked without this route */
      });
    return () => {
      cancelled = true;
    };
  }, [initialModel]);

  const model = localModel ?? initialModel ?? null;

  const update = async (body: { enabled?: boolean; reset?: boolean }, note: string) => {
    setBusy(true);
    try {
      const next = await apiMutate<PriorityModelStatus>('/api/system/priority-model', 'PUT', body);
      setLocalModel(next);
      onChanged?.(next);
      onMessage?.(note);
    } catch (err) {
      onMessage?.(`Couldn't update priority learning: ${errorMessageOf(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const matchPct = Math.round((model?.weights.match ?? 0.6) * 100);
  const timePct = Math.round((model?.weights.time ?? 0.4) * 100);
  const idealMin = Math.round(model?.weights.idealMinDays ?? 5);
  const idealMax = Math.round(model?.weights.idealMaxDays ?? 21);

  return (
    <DataSection
      title="Priority ranking (machine learning)"
      description="Learns offline from your Inbox Track and Pass decisions to rank Top picks and Priority sort—no external AI calls."
      className={className}
    >
      {!model ? (
        <p className="text-xs text-ink-muted">Loading priority learning status…</p>
      ) : (
        <div className="space-y-3" data-testid="priority-model-section">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {!model.enabled ? (
                <Chip tone="neutral">Off (default formula)</Chip>
              ) : model.active ? (
                <Chip tone="ok">
                  <Sparkles aria-hidden="true" className="mr-1 h-3 w-3" />
                  Learning live ({Math.round(model.confidence * 100)}% confidence)
                </Chip>
              ) : (
                <Chip tone="warn">
                  Collecting decisions ({model.totalDecisions}/{model.minSamples})
                </Chip>
              )}
              <span className="text-xs text-ink-muted">
                {model.positiveDecisions} tracked · {model.negativeDecisions} passed
                {model.cvAuc !== null ? ` · Hold-out AUC ${Math.round(model.cvAuc * 100)}%` : ''}
                {model.cvAccuracy !== null ? ` (${Math.round(model.cvAccuracy * 100)}% acc)` : ''}
              </span>
            </div>

            <div className="flex items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-ink">
                <input
                  type="checkbox"
                  checked={model.enabled}
                  disabled={busy}
                  onChange={e =>
                    void update(
                      { enabled: e.target.checked },
                      e.target.checked ? 'Learned priority ranking turned on.' : 'Learned priority ranking turned off.'
                    )
                  }
                />
                Use learned priority ranking
              </label>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || model.totalDecisions === 0}
                onClick={() => void update({ reset: true }, 'Priority learning reset from now.')}
              >
                <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                Reset learning
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap gap-4 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-ink-muted">
            <span>
              Match weight: <strong className="font-mono text-ink">{matchPct}%</strong>
            </span>
            <span>
              Deadline window: <strong className="font-mono text-ink">{timePct}%</strong>
            </span>
            <span>
              Best lead time:{' '}
              <strong className="font-mono text-ink">
                {idealMin}–{idealMax} days
              </strong>
            </span>
          </div>

          {(model.topBoosts.length > 0 || model.topPenalties.length > 0) && (
            <div className="grid gap-3 md:grid-cols-2">
              {model.topBoosts.length > 0 && (
                <div>
                  <div className="mb-1 text-xs font-semibold text-ink">Top learned boosts</div>
                  <div className="flex flex-wrap gap-1.5">
                    {model.topBoosts.map(item => (
                      <Chip key={`${item.kind}:${item.key}`} tone="ok">
                        {item.label} +{item.delta} ({item.positives}✓/{item.negatives}✕)
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
              {model.topPenalties.length > 0 && (
                <div>
                  <div className="mb-1 text-xs font-semibold text-ink">Top learned penalties</div>
                  <div className="flex flex-wrap gap-1.5">
                    {model.topPenalties.map(item => (
                      <Chip key={`${item.kind}:${item.key}`} tone="neutral">
                        {item.label} {item.delta} ({item.positives}✓/{item.negatives}✕)
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </DataSection>
  );
}
