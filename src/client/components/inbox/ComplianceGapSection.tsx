import { useEffect, useState } from 'react';
import { ShieldAlert, ShieldCheck, Users } from 'lucide-react';
import type { BidTeamMember, CompanyProfile, GapReport, Tender } from '../../../shared/types';
import { Button, Chip } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { asErrorLike } from '../../../shared/errors.js';

interface ComplianceGapSectionProps {
  tender: Tender;
  onTenderUpdated?: (tender: Tender) => void;
  onOpenVault?: () => void;
}

export function ComplianceGapSection({ tender, onTenderUpdated, onOpenVault }: ComplianceGapSectionProps) {
  const [companies, setCompanies] = useState<CompanyProfile[]>([]);
  const [bidTeam, setBidTeam] = useState<BidTeamMember[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [savingTeam, setSavingTeam] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const report: GapReport | null =
    tender.gap_report && typeof tender.gap_report === 'object' ? (tender.gap_report as GapReport) : null;

  useEffect(() => {
    let active = true;
    Promise.all([
      apiJson<CompanyProfile[]>('/api/vault/companies').catch(() => []),
      apiJson<{ members: BidTeamMember[] }>(`/api/tenders/${tender.id}/bid-team`).catch(() => ({ members: [] }))
    ]).then(([comps, teamRes]) => {
      if (!active) return;
      setCompanies(comps || []);
      setBidTeam(teamRes?.members || []);
    });
    return () => {
      active = false;
    };
  }, [tender.id]);

  const leadId = bidTeam.find(m => m.role === 'lead')?.company_id || '';
  const jvIds = new Set(bidTeam.filter(m => m.role === 'jv_partner').map(m => m.company_id));

  const persistTeam = async (nextMembers: Array<{ company_id: string; role: 'lead' | 'jv_partner' }>) => {
    setSavingTeam(true);
    try {
      const res = await apiMutate<{ members: BidTeamMember[] }>(`/api/tenders/${tender.id}/bid-team`, 'PUT', {
        members: nextMembers
      });
      setBidTeam(res.members || []);
    } catch {
      setError('Could not save Bid Team assignment.');
    } finally {
      setSavingTeam(false);
    }
  };

  const handleLeadChange = (companyId: string) => {
    const next: Array<{ company_id: string; role: 'lead' | 'jv_partner' }> = [];
    if (companyId) next.push({ company_id: companyId, role: 'lead' });
    for (const id of jvIds) {
      if (id !== companyId) next.push({ company_id: id, role: 'jv_partner' });
    }
    void persistTeam(next);
  };

  const handleToggleJv = (companyId: string) => {
    const next: Array<{ company_id: string; role: 'lead' | 'jv_partner' }> = [];
    if (leadId) next.push({ company_id: leadId, role: 'lead' });
    const nextJv = new Set(jvIds);
    if (nextJv.has(companyId)) nextJv.delete(companyId);
    else nextJv.add(companyId);
    for (const id of nextJv) {
      if (id !== leadId) next.push({ company_id: id, role: 'jv_partner' });
    }
    void persistTeam(next);
  };

  const handleAnalyzeGaps = async () => {
    setAnalyzing(true);
    setError(null);
    try {
      const res = await apiMutate<{ gap_report: GapReport; tender?: Tender }>(`/api/tenders/${tender.id}/gaps`, 'POST');
      if (res.tender) {
        onTenderUpdated?.(res.tender);
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setError(err?.message || 'Compliance gap analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const riskTone = (level: string): 'danger' | 'warn' | 'neutral' => {
    if (level === 'high') return 'danger';
    if (level === 'medium') return 'warn';
    return 'neutral';
  };

  return (
    <div className="space-y-3 rounded-xl border border-line bg-surface-2 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-accent" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-ink-muted">
            Bid Team & Compliance Gap Analysis
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenVault && (
            <Button size="sm" variant="ghost" onClick={onOpenVault}>
              Open Firm Vault →
            </Button>
          )}
          <Button size="sm" variant="primary" onClick={() => void handleAnalyzeGaps()} disabled={analyzing}>
            {analyzing ? 'Analyzing Gaps…' : report ? 'Re-run Gap Analysis' : 'Analyze Gaps'}
          </Button>
        </div>
      </div>

      {companies.length === 0 && onOpenVault && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line bg-surface px-3 py-2 text-xs text-ink-muted">
          <span>No companies registered in Firm Vault yet.</span>
          <button
            type="button"
            onClick={onOpenVault}
            className="cursor-pointer font-semibold text-accent hover:underline"
          >
            Open Firm Vault →
          </button>
        </div>
      )}

      {companies.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5">
            <Users className="h-3.5 w-3.5 text-ink-muted" />
            <span className="font-semibold text-ink-muted">Lead Bidder:</span>
            <select
              value={leadId}
              disabled={savingTeam}
              onChange={e => handleLeadChange(e.target.value)}
              className="h-8 rounded-md border border-line bg-surface px-2 text-xs"
            >
              <option value="">Select Lead…</option>
              {companies.map(c => (
                <option key={c.id} value={c.id}>
                  {c.short_name}
                </option>
              ))}
            </select>
          </label>
          {companies.filter(c => c.id !== leadId).length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-ink-muted">JV Partners:</span>
              {companies
                .filter(c => c.id !== leadId)
                .map(c => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={jvIds.has(c.id)}
                    disabled={savingTeam}
                    onClick={() => handleToggleJv(c.id)}
                    className={`cursor-pointer rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                      jvIds.has(c.id)
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line bg-surface text-ink-muted'
                    }`}
                  >
                    {c.short_name}
                  </button>
                ))}
            </div>
          )}
        </div>
      )}

      {error && (
        <div role="alert" className="rounded bg-danger-soft px-3 py-2 text-xs text-danger">
          {error}
        </div>
      )}

      {report && (
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <Chip
                tone={
                  report.overall_readiness === 'ready'
                    ? 'ok'
                    : report.overall_readiness === 'critical_gaps'
                      ? 'danger'
                      : 'warn'
                }
              >
                {report.overall_readiness === 'ready'
                  ? 'Ready'
                  : report.overall_readiness === 'critical_gaps'
                    ? 'Critical Gaps'
                    : 'Gaps Found'}
              </Chip>
              <span className="font-medium text-ink">{report.summary}</span>
            </div>
            <span className="font-mono text-[11px] text-ink-muted">{report.model}</span>
          </div>

          {report.gaps.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-ok/30 bg-ok-soft px-3 py-2 text-xs text-ok">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>All checked requirements are satisfied by verified Firm Vault records.</span>
            </div>
          ) : (
            <div className="space-y-2">
              {report.gaps.map((gap, idx) => (
                <div
                  key={`${gap.area}-${idx}`}
                  className="rounded-lg border border-line bg-surface p-3 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-ink">
                      {gap.area}: {gap.requirement}
                    </span>
                    <Chip tone={riskTone(gap.risk_level)}>{gap.risk_level.toUpperCase()}</Chip>
                  </div>
                  <p className="text-ink-muted">{gap.description}</p>
                  <p className="font-medium text-accent">Action: {gap.recommendation}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
