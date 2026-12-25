import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { asErrorLike } from '../../../../shared/errors.js';
import { VERDICT_LABELS, type QualifyReport, type QualifyVerdict } from '../../../../shared/qualify';
import type { Tender } from '../../../../shared/types';
import { apiJson } from '../../../utils/apiClient';
import { Button, Chip, Panel } from '../../../ui';
import { QualifyDrop } from './QualifyDrop';
import { ConditionLine, CriterionLine } from './QualifyLines';

const VERDICT_TONES: Record<QualifyVerdict, 'ok' | 'warn' | 'danger' | 'neutral'> = {
  bid: 'ok',
  can_pass: 'warn',
  partner: 'warn',
  skip: 'danger',
  check: 'warn',
  unknown: 'neutral'
};

const validReport = (value: unknown): value is QualifyReport =>
  Boolean(value) && typeof value === 'object' && Array.isArray((value as QualifyReport).criteria);

/**
 * Can we bid (EX-1b): pass or fail conditions, the marks reached per criterion with the records behind them, and a
 * recommendation. Worked out on this PC; no AI call.
 */
export function QualifyPanel({
  tender,
  onTenderUpdated
}: {
  tender: Tender;
  onTenderUpdated?: (tender: Tender) => void;
}) {
  const [report, setReport] = useState<QualifyReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await apiJson<QualifyReport>(`/api/compliance/tender/${tender.id}/qualify`);
      if (validReport(next)) setReport(next);
      setError(null);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not work out the qualify page.');
    } finally {
      setLoading(false);
    }
  }, [tender.id]);

  // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
  useEffect(() => void load(), [load]);

  const totals = report?.totals;
  const empty = report !== null && report.conditions.length === 0 && report.criteria.length === 0;
  // A pass that leans on nearly all the judged marks is advised against, like Skip.
  const need = report?.needs_judged;
  const thin = need?.thin === true;
  const toggle = () => {
    // The matrix below may have changed since the page was last worked out.
    if (!open) void load();
    setOpen(o => !o);
  };

  return (
    <Panel className="space-y-2.5 p-3 text-xs" testId="qualify-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="flex items-center gap-1 text-sm font-bold text-ink"
            aria-expanded={open}
            onClick={toggle}
          >
            {open ? (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            )}
            Can we bid?
          </button>
          {report && !empty && (
            <Chip tone={thin ? 'danger' : VERDICT_TONES[report.verdict]}>
              {need
                ? `Can pass${thin ? ', very thin' : ''}: needs ${need.needed} of ${need.of} judged marks`
                : VERDICT_LABELS[report.verdict]}
            </Chip>
          )}
          {totals && totals.marks > 0 && (
            <Chip>
              {totals.strict} of {totals.marks} marks proven
            </Chip>
          )}
          {report?.pass_mark && <Chip>Pass mark {report.pass_mark.marks}</Chip>}
          {report?.pass_mark_check && <Chip tone="warn">Check the pass mark</Chip>}
        </div>
        <Button size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className="h-3.5 w-3.5" />
          Check again
        </Button>
      </div>

      {error && (
        <div role="alert" className="rounded bg-danger-soft px-2.5 py-1.5 font-medium text-danger">
          {error}
        </div>
      )}

      {empty && <p className="text-ink-muted">Read the RFP in the compliance matrix below, then check again.</p>}

      {open && report && !empty && (
        <div className="space-y-3">
          <ul className="list-disc space-y-1 pl-4 text-ink">
            {report.reasons.map(reason => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>

          {totals && totals.marks > 0 && (
            <dl className="grid gap-x-4 gap-y-1 rounded-lg border border-line bg-surface p-2.5 sm:grid-cols-2">
              <div>
                <dt className="text-ink-muted">Counted marks</dt>
                <dd className="font-semibold text-ink">
                  {totals.counted}
                  {report.pass_mark ? ` (pass mark ${report.pass_mark.marks})` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">Judged on the writing</dt>
                <dd className="font-semibold text-ink">
                  {totals.judged}, {totals.judged_share}% of all marks
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">Proven, if checked strictly</dt>
                <dd className="font-semibold text-ink">{totals.strict}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">If every claim is accepted</dt>
                <dd className="font-semibold text-ink">{totals.accepted}</dd>
              </div>
              {totals.unset + totals.unchecked > 0 && (
                <div className="text-warn sm:col-span-2">
                  {totals.unset > 0 && `${totals.unset} marks are not set as counted or judged. `}
                  {totals.unchecked > 0 && `${totals.unchecked} counted marks could not be worked out.`}
                </div>
              )}
            </dl>
          )}

          {report.conditions.length > 0 && (
            <section aria-label="Pass or fail conditions">
              <h4 className="mb-1 font-bold text-ink">Pass or fail conditions</h4>
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {report.conditions.map(line => (
                  <ConditionLine key={line.id} line={line} />
                ))}
              </ul>
            </section>
          )}

          {report.criteria.length > 0 && (
            <section aria-label="Marking criteria">
              <h4 className="mb-1 font-bold text-ink">Marking criteria</h4>
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {report.criteria.map(line => (
                  <CriterionLine key={line.id} line={line} />
                ))}
              </ul>
            </section>
          )}

          {report.questions.length > 0 && (
            <section aria-label="Questions for the client">
              <h4 className="mb-1 font-bold text-ink">Questions to ask the client before bidding</h4>
              <ul className="list-disc space-y-1 pl-4 text-ink">
                {report.questions.map(question => (
                  <li key={question}>{question}</li>
                ))}
              </ul>
            </section>
          )}

          <p className="text-2xs text-ink-muted">
            Counted from the records of {report.team.join(', ') || 'no company yet'}.
            {report.price_lines > 0 && ` ${report.price_lines} price line(s) are scored from the price and left out.`}
            {report.earlier_lines > 0 && ` ${report.earlier_lines} line(s) from an earlier reading are left out.`}
          </p>
        </div>
      )}

      {report && !empty && (thin || report.verdict === 'skip' || report.verdict === 'partner') && (
        <QualifyDrop tender={tender} onDropped={() => onTenderUpdated?.({ ...tender, pipeline_status: 'Passed' })} />
      )}
    </Panel>
  );
}
