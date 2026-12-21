import { useId, useState } from 'react';
import { Users } from 'lucide-react';
import type { BidTeamMember, CompanyProfile, StudioPreflightSummary } from '../../../shared/types';
import { asErrorLike } from '../../../shared/errors.js';
import { FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';

interface StudioBidTeamBarProps {
  tenderId: string;
  companies: CompanyProfile[];
  bidTeam: BidTeamMember[];
  hasPrimaryCompany: boolean;
  onSaved: (result: { bidTeam: BidTeamMember[]; preflight: StudioPreflightSummary }) => void;
}

const isOwnCompany = (company: CompanyProfile) => company.firm_role !== 'jv_partner';

/**
 * Per-opportunity Lead Bidder selector & JV partner multi-select chips (S-4).
 * Saves immediately to PUT /api/proposals/:tenderId/bid-team and refreshes pre-flight checks.
 */
export function StudioBidTeamBar({ tenderId, companies, bidTeam, hasPrimaryCompany, onSaved }: StudioBidTeamBarProps) {
  const leadSelectId = useId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ownCompanies = companies.filter(isOwnCompany);
  const currentLeadIdRaw = bidTeam.find(m => m.role === 'lead')?.company_id ?? '';
  const currentLeadIsEligible = ownCompanies.some(c => c.id === currentLeadIdRaw);
  const selectedLeadId = currentLeadIsEligible ? currentLeadIdRaw : '';
  const selectedJvIds = bidTeam
    .filter(m => m.role === 'jv_partner' && m.company_id !== selectedLeadId)
    .map(m => m.company_id);

  const jvCandidates = companies.filter(c => c.id !== selectedLeadId);

  const persistTeam = async (nextLeadId: string | null, nextJvIds: string[]) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiMutate<{
        success: boolean;
        bidTeam: BidTeamMember[];
        preflight: StudioPreflightSummary;
      }>(`/api/proposals/${tenderId}/bid-team`, 'PUT', {
        leadCompanyId: nextLeadId,
        jvPartnerIds: nextJvIds.filter(id => id !== nextLeadId)
      });
      onSaved({ bidTeam: res.bidTeam, preflight: res.preflight });
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setError(err?.message || 'Could not update bid team.');
    } finally {
      setSaving(false);
    }
  };

  if (companies.length === 0) {
    return (
      <div
        className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink-muted"
        data-testid="studio-bid-team-bar"
      >
        <Users aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span>No companies in Firm Vault yet. Add your company under Sources → Firm Vault to assign a bid team.</span>
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-lg border border-line bg-surface px-3 py-2.5" data-testid="studio-bid-team-bar">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-[14rem] flex-1 flex-wrap items-center gap-2 sm:flex-initial">
          <label
            htmlFor={leadSelectId}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink whitespace-nowrap"
          >
            <Users aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
            Lead bidder
          </label>
          <select
            id={leadSelectId}
            value={selectedLeadId}
            disabled={saving}
            onChange={e => {
              const nextLead = e.target.value || null;
              const nextJv = selectedJvIds.filter(id => id !== nextLead);
              void persistTeam(nextLead, nextJv);
            }}
            className={`${FIELD_INPUT_CLASS} h-8 w-auto min-w-[13rem] py-1 text-xs`}
          >
            <option value="">{hasPrimaryCompany ? 'Select lead bidder…' : 'Choose your primary company'}</option>
            {ownCompanies.map(comp => (
              <option key={comp.id} value={comp.id}>
                {comp.short_name}
                {comp.firm_role === 'own_sister' ? ' (Sister)' : comp.firm_role === 'own_primary' ? ' (Primary)' : ''}
              </option>
            ))}
          </select>
        </div>

        {jvCandidates.length > 0 && (
          <fieldset className="flex flex-wrap items-center gap-1.5" disabled={saving}>
            <legend className="sr-only">JV partners</legend>
            <span aria-hidden="true" className="mr-0.5 text-xs font-semibold text-ink-muted">
              JV partner(s)
            </span>
            {jvCandidates.map(comp => {
              const checked = selectedJvIds.includes(comp.id);
              return (
                <label
                  key={comp.id}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition focus-within:ring-2 focus-within:ring-accent/40 ${
                    checked
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-line bg-surface-2 text-ink-muted hover:text-ink'
                  } ${saving ? 'opacity-60' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    aria-label={`JV partner ${comp.short_name}`}
                    onChange={() => {
                      const nextJv = checked ? selectedJvIds.filter(id => id !== comp.id) : [...selectedJvIds, comp.id];
                      void persistTeam(selectedLeadId || null, nextJv);
                    }}
                    className="sr-only"
                  />
                  <span>{comp.short_name}</span>
                  {comp.firm_role === 'own_sister' && <span className="text-2xs opacity-75">(Sister)</span>}
                </label>
              );
            })}
          </fieldset>
        )}

        {saving && (
          <span role="status" className="ml-auto text-2xs font-medium text-ink-muted">
            Saving…
          </span>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded bg-danger-soft px-2.5 py-1.5 text-xs font-medium text-danger">
          {error}
        </div>
      )}
    </div>
  );
}
