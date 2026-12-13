import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import type { FitDisagreementDecision, FitDisagreementKind, FitDisagreementSummary } from '../../../shared/tenderFit';
import { Button, Chip, errorMessageOf } from '../../ui';
import { apiJson } from '../../utils/apiClient';
import { FitScoreChip } from '../inbox/FitInfo';

const DECISION_LABELS: Record<FitDisagreementDecision, string> = {
  track: 'Tracked',
  watch: 'Watched',
  keep: 'Moved to Inbox',
  pass: 'Passed'
};

function formatDecisionDate(iso: string): string {
  const ms = new Date(iso).getTime();
  if (isNaN(ms)) return '';
  return new Date(ms).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Karachi'
  });
}

interface FitDisagreementsPanelProps {
  refreshKey?: string | number | null;
}

/** Collapsible list of tenders where Track/Watch/Pass choices disagreed with the AI fit score. */
export function FitDisagreementsPanel({ refreshKey }: FitDisagreementsPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [kindFilter, setKindFilter] = useState<'all' | FitDisagreementKind>('all');
  const [summary, setSummary] = useState<FitDisagreementSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((filter: 'all' | FitDisagreementKind) => {
    const qs = filter === 'all' ? '' : `?kind=${filter}`;
    return apiJson<FitDisagreementSummary>(`/api/ai/fit/disagreements${qs}`);
  }, []);

  useEffect(() => {
    let cancelled = false;
    load(kindFilter)
      .then(data => {
        if (cancelled || !data) return;
        setSummary(data);
        setError(null);
      })
      .catch(err => {
        if (cancelled) return;
        setError(errorMessageOf(err));
      });
    return () => {
      cancelled = true;
    };
  }, [kindFilter, refreshKey, load]);

  const handleRefresh = () => {
    setLoading(true);
    load(kindFilter)
      .then(data => {
        if (!data) return;
        setSummary(data);
        setError(null);
      })
      .catch(err => setError(errorMessageOf(err)))
      .finally(() => setLoading(false));
  };

  const totalDisagreements = summary ? summary.falseNegatives + summary.falsePositives : 0;
  const pct =
    summary?.agreementRate !== null && summary?.agreementRate !== undefined
      ? `${Math.round(summary.agreementRate * 100)}% agreement`
      : null;

  return (
    <div className="border-t border-line pt-3" data-testid="fit-disagreements-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(prev => !prev)}
          className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-ink hover:text-accent"
        >
          {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          Score disagreements
          {summary ? (
            <Chip tone={totalDisagreements > 0 ? 'warn' : 'ok'}>
              {totalDisagreements > 0 ? `${totalDisagreements} to review` : 'All matched'}
            </Chip>
          ) : null}
          {pct ? <span className="text-xs font-normal text-ink-muted">{pct}</span> : null}
        </button>

        {expanded ? (
          <Button size="sm" variant="ghost" disabled={loading} onClick={handleRefresh}>
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        ) : null}
      </div>

      {expanded ? (
        <div className="mt-3 space-y-3">
          {error ? (
            <div className="rounded-lg bg-danger-soft p-2.5 text-xs text-danger">
              Couldn&apos;t load disagreements: {error}
            </div>
          ) : !summary || summary.totalEvaluated === 0 ? (
            <p className="text-xs text-ink-muted">
              No scored tenders have been tracked or passed yet. As you triage scored tenders, any mismatches appear
              here.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  aria-pressed={kindFilter === 'all'}
                  onClick={() => setKindFilter('all')}
                  className={`cursor-pointer rounded-full border px-3 py-1 font-semibold transition ${
                    kindFilter === 'all'
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-line bg-surface text-ink-muted hover:text-ink'
                  }`}
                >
                  All ({totalDisagreements})
                </button>
                <button
                  type="button"
                  aria-pressed={kindFilter === 'false_negative'}
                  onClick={() => setKindFilter('false_negative')}
                  className={`cursor-pointer rounded-full border px-3 py-1 font-semibold transition ${
                    kindFilter === 'false_negative'
                      ? 'border-warn bg-warn-soft text-warn'
                      : 'border-line bg-surface text-ink-muted hover:text-ink'
                  }`}
                >
                  Scored low, you wanted ({summary.falseNegatives})
                </button>
                <button
                  type="button"
                  aria-pressed={kindFilter === 'false_positive'}
                  onClick={() => setKindFilter('false_positive')}
                  className={`cursor-pointer rounded-full border px-3 py-1 font-semibold transition ${
                    kindFilter === 'false_positive'
                      ? 'border-warn bg-warn-soft text-warn'
                      : 'border-line bg-surface text-ink-muted hover:text-ink'
                  }`}
                >
                  Scored high, you passed ({summary.falsePositives})
                </button>
              </div>

              {summary.topSectors.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                  <span>Sectors to refine:</span>
                  {summary.topSectors.map(s => (
                    <Chip key={s.sector} tone="neutral">
                      {s.sector}: {s.falseNegatives + s.falsePositives}
                    </Chip>
                  ))}
                </div>
              ) : null}

              {summary.items.length === 0 ? (
                <p className="text-xs text-ink-muted">
                  No disagreements in this view — your choices match the AI fit scores.
                </p>
              ) : (
                <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {summary.items.map(item => (
                    <li
                      key={`${item.tenderId}-${item.decidedAt}`}
                      data-testid="fit-disagreement-row"
                      className="rounded-lg border border-line bg-surface p-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-ink">{item.title}</span>
                        <div className="flex items-center gap-1.5">
                          <FitScoreChip item={{ fit_score: item.fitScore }} />
                          <Chip tone={item.decision === 'pass' ? 'warn' : 'ok'}>
                            {DECISION_LABELS[item.decision] ?? item.decision}
                          </Chip>
                        </div>
                      </div>
                      <div className="mt-1 text-ink-muted">
                        {[item.organization, item.portalName, formatDecisionDate(item.decidedAt)]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                      {item.fitReason ? <div className="mt-1 text-ink-muted">AI: {item.fitReason}</div> : null}
                      {item.fitChanged ? (
                        <div className="mt-1 text-ink-muted" data-testid="fit-changed-note">
                          AI changed its view since this decision (score shown is from then).
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
