import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  ELIGIBILITY_VERDICT_LABELS,
  type EligibilityClauseResult,
  type EligibilityVerdict
} from '../../../shared/eligibility';
import type { Tender } from '../../../shared/types';
import { asErrorLike } from '../../../shared/errors';
import { Button, Chip } from '../../ui';
import { SECTION_LABEL_CLASS } from '../../ui/panels';
import { apiMutate } from '../../utils/apiClient';

function verdictTone(verdict: EligibilityVerdict): 'ok' | 'danger' | 'neutral' {
  if (verdict === 'eligible_solo' || verdict === 'eligible_jv') return 'ok';
  return verdict === 'knockout_gap' ? 'danger' : 'neutral';
}

/** The one-word verdict badge on an Inbox row and the Detail header; nothing until a check has run. */
export function EligibilityChip({ tender }: { tender: Pick<Tender, 'eligibility_status' | 'eligibility_report'> }) {
  const verdict = tender.eligibility_status;
  if (!verdict) return null;
  const report = tender.eligibility_report;
  const partner = verdict === 'eligible_jv' && report?.partner ? ` (${report.partner})` : '';
  return (
    <span className="shrink-0" data-testid="eligibility-chip">
      <Chip tone={verdictTone(verdict)} title={report?.summary}>
        {ELIGIBILITY_VERDICT_LABELS[verdict]}
        {partner}
      </Chip>
    </span>
  );
}

const STATUS_LABEL: Record<EligibilityClauseResult['status'], string> = {
  met: 'Met',
  met_with_jv: 'Met with JV',
  gap: 'Gap',
  check: 'Confirm by hand'
};

function statusTone(status: EligibilityClauseResult['status']): 'ok' | 'danger' | 'warn' | 'neutral' {
  return status === 'met' ? 'ok' : status === 'gap' ? 'danger' : status === 'met_with_jv' ? 'warn' : 'neutral';
}

interface EligibilitySectionProps {
  tender: Tender;
  onTenderSaved: (tender: Tender) => void;
}

/** Detail Overview section: the verdict, each RFP clause with its page and the Vault records matched, and Check eligibility. */
export function EligibilitySection({ tender, onTenderSaved }: EligibilitySectionProps) {
  const [busy, setBusy] = useState<'check' | 'refresh' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const report = tender.eligibility_report ?? null;

  const run = async (refresh: boolean) => {
    setBusy(refresh ? 'refresh' : 'check');
    setError(null);
    try {
      const res = await apiMutate<{ tender?: Tender }>(`/api/tenders/${tender.id}/eligibility`, 'POST', { refresh });
      if (res.tender) onTenderSaved(res.tender);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not check eligibility.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="order-2 space-y-2" data-testid="eligibility-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={`flex items-center gap-1.5 ${SECTION_LABEL_CLASS}`}>
          <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
          Eligibility (RFP vs Firm Vault)
        </h3>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void run(false)}>
            {busy === 'check' ? 'Checking…' : 'Check eligibility'}
          </Button>
          {report && (
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void run(true)}>
              {busy === 'refresh' ? 'Reading RFP…' : 'Read RFP again'}
            </Button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}

      {!report ? (
        <p className="text-sm text-ink-muted">
          Not checked yet. Open high-fit tenders are checked automatically once their documents are read.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <EligibilityChip tender={tender} />
            <span className="text-ink-muted">{report.summary}</span>
          </div>
          <ul className="divide-y divide-line rounded-lg border border-line text-sm" data-testid="eligibility-clauses">
            {report.clauses.map((clause, i) => (
              <li key={`${clause.kind}-${i}`} className="space-y-0.5 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Chip tone={statusTone(clause.status)}>{STATUS_LABEL[clause.status]}</Chip>
                  <span className="font-medium">{clause.requirement}</span>
                  {clause.citation && <span className="font-mono text-2xs text-ink-muted">{clause.citation}</span>}
                </div>
                {clause.evidence.length > 0 && (
                  <p className="text-xs text-ink-muted">
                    {clause.by ? `${clause.by}: ` : ''}
                    {clause.evidence.join('; ')}
                  </p>
                )}
                {clause.note && <p className="text-xs text-danger">{clause.note}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
