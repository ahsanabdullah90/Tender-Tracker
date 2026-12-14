import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Landmark } from 'lucide-react';
import type { AgencyHistorySummary, OpportunityStatus } from '../../../shared/types';
import { apiJson } from '../../utils/apiClient';
import { formatDate } from '../../utils/format';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

/** Outcome counters shown on the card, in pipeline order (Upgrade 5.2). */
const OUTCOME_LABELS: Array<{ status: OpportunityStatus; label: string }> = [
  { status: 'Won', label: 'Won' },
  { status: 'Lost', label: 'Lost' },
  { status: 'Cancelled', label: 'Cancelled' },
  { status: 'Submitted', label: 'Submitted' },
  { status: 'Preparing Bid', label: 'In progress' },
  { status: 'Planned', label: 'Planned' },
  { status: 'Under Review', label: 'To be decided' },
  { status: 'Passed', label: 'Passed' }
];

type LoadResult = { tenderId: string; summary: AgencyHistorySummary | null; failed: boolean };

/** Summaries already loaded this session, so revisiting a tender does not fetch again (CL-6). */
const historyCache = new Map<string, AgencyHistorySummary>();
const HISTORY_CACHE_MAX = 200;

function isSummary(value: unknown): value is AgencyHistorySummary {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AgencyHistorySummary).totalTenders === 'number' &&
    Array.isArray((value as AgencyHistorySummary).recent)
  );
}

function formatClosing(iso: string | null): string {
  if (!iso) return 'No deadline';
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? formatDate(ts) : 'No deadline';
}

/**
 * Agency History (Upgrade 5.2): how often this procuring agency tenders, how often it issues
 * corrigenda, its usual publication-to-closing window and our past outcomes with it.
 */
export function AgencyHistoryCard({
  tenderId,
  organization,
  onOpenTender
}: {
  tenderId: string;
  organization: string;
  onOpenTender?: (tenderId: string) => void;
}) {
  const [result, setResult] = useState<LoadResult | null>(null);
  // Collapsed by default and loaded on first expand, so moving through the Inbox costs no extra
  // request; once opened it stays open (and loads) for the next tender too.
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!expanded) return;
    if (historyCache.has(tenderId)) return;
    let cancelled = false;
    apiJson<unknown>(`/api/tenders/${encodeURIComponent(tenderId)}/agency-history`)
      .then(data => {
        if (isSummary(data)) {
          historyCache.set(tenderId, data);
          if (historyCache.size > HISTORY_CACHE_MAX) historyCache.delete(historyCache.keys().next().value as string);
        }
        if (!cancelled) setResult({ tenderId, summary: isSummary(data) ? data : null, failed: !isSummary(data) });
      })
      .catch(() => {
        if (!cancelled) setResult({ tenderId, summary: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [tenderId, expanded]);

  const cachedSummary = historyCache.get(tenderId);
  const current =
    result?.tenderId === tenderId ? result : cachedSummary ? { tenderId, summary: cachedSummary, failed: false } : null;
  const summary = current?.summary ?? null;
  const bodyId = `agency-history-${tenderId}`;

  return (
    <section aria-label="Agency history" data-testid="agency-history" className="rounded-lg border border-line">
      <h3 className="m-0">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded(prev => !prev)}
          className={`flex min-h-[44px] w-full items-center gap-2 px-3 py-2 text-left ${SECTION_LABEL_CLASS}`}
        >
          {expanded ? (
            <ChevronDown aria-hidden="true" className="h-4 w-4" />
          ) : (
            <ChevronRight aria-hidden="true" className="h-4 w-4" />
          )}
          <Landmark aria-hidden="true" className="h-4 w-4" />
          <span>Agency history</span>
          {summary && summary.totalTenders > 0 && (
            <span className="ml-auto font-mono normal-case tracking-normal">
              {summary.totalTenders} prior {summary.totalTenders === 1 ? 'tender' : 'tenders'}
            </span>
          )}
        </button>
      </h3>

      {expanded && (
        <div id={bodyId} className="space-y-3 border-t border-line px-3 py-3 text-sm">
          {!current ? (
            <p className="text-ink-muted">Loading agency history…</p>
          ) : current.failed || !summary ? (
            <p className="text-ink-muted">Agency history is unavailable right now.</p>
          ) : summary.totalTenders === 0 ? (
            <p data-testid="agency-history-empty" className="text-ink-muted">
              No earlier tenders from {organization || 'this agency'} in your database yet.
            </p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <div className="rounded-lg bg-surface-2 px-3 py-2">
                  <dt className="text-xs text-ink-muted">Prior tenders</dt>
                  <dd data-testid="agency-total" className="font-mono font-semibold">
                    {summary.totalTenders}
                  </dd>
                </div>
                <div className="rounded-lg bg-surface-2 px-3 py-2">
                  <dt className="text-xs text-ink-muted">Corrigenda</dt>
                  <dd data-testid="agency-corrigendum-rate" className="font-mono font-semibold">
                    {Math.round(summary.corrigendumRate * 100)}% ({summary.corrigendumCount})
                  </dd>
                </div>
                <div className="rounded-lg bg-surface-2 px-3 py-2">
                  <dt className="text-xs text-ink-muted">Avg. bidding window</dt>
                  <dd data-testid="agency-lead-time" className="font-mono font-semibold">
                    {summary.avgLeadTimeDays === null ? 'Unknown' : `${summary.avgLeadTimeDays} days`}
                  </dd>
                </div>
              </dl>

              <ul aria-label="Our outcomes with this agency" className="flex flex-wrap gap-1.5">
                {OUTCOME_LABELS.map(({ status, label }) => (
                  <li
                    key={status}
                    data-testid={`agency-outcome-${status.replace(/\s+/g, '-').toLowerCase()}`}
                    className="rounded-full bg-surface-2 px-2.5 py-1 text-xs"
                  >
                    {label}: <span className="font-mono font-semibold">{summary.outcomes[status] ?? 0}</span>
                  </li>
                ))}
              </ul>

              <div>
                <h4 className="mb-1 text-xs font-semibold text-ink-muted">Recent tenders from this agency</h4>
                <ul className="space-y-1">
                  {summary.recent.map(prior => {
                    const label = (
                      <>
                        <span className="min-w-0 flex-1 truncate">{prior.title}</span>
                        <span className="shrink-0 text-xs text-ink-muted">
                          {prior.pipeline_status} · {formatClosing(prior.closing_date)}
                          {prior.has_corrigendum === 1 ? ' · corrigendum' : ''}
                        </span>
                      </>
                    );
                    return (
                      <li key={prior.id}>
                        {onOpenTender ? (
                          <button
                            type="button"
                            onClick={() => onOpenTender(prior.id)}
                            className="flex min-h-[32px] w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-surface-2 hover:underline"
                          >
                            {label}
                          </button>
                        ) : (
                          <div className="flex items-center gap-2 px-2 py-1">{label}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
