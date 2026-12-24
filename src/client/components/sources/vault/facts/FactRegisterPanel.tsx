/** Firm Vault fact register (EX-1a): one recorded figure per company, with the file and page that prove it. */
import { useCallback, useEffect, useState } from 'react';
import { ClipboardList, Pencil, Plus, Trash2 } from 'lucide-react';
import { asErrorLike } from '../../../../../shared/errors';
import { FACT_COMPLETION_LABELS, type FirmFact, type ProvenProjectCount } from '../../../../../shared/factTypes';
import type { CompanyProfile, KnowledgeBaseItem } from '../../../../../shared/types';
import { Button, Chip, Panel } from '../../../../ui';
import { apiJson, apiMutate } from '../../../../utils/apiClient';
import { FactForm } from './FactForm';
import { bodyFromForm, emptyFactForm, formFromFact, factValueLabel, type FactFormState } from './factFormState';

export interface FactRegisterPanelProps {
  companies: CompanyProfile[];
  documents: KnowledgeBaseItem[];
  selectedCompanyId: string | null;
}

export function FactRegisterPanel({ companies, documents, selectedCompanyId }: FactRegisterPanelProps) {
  const [facts, setFacts] = useState<FirmFact[]>([]);
  const [form, setForm] = useState<FactFormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [counts, setCounts] = useState<ProvenProjectCount[]>([]);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick(n => n + 1), []);

  useEffect(() => {
    let live = true;
    const query = selectedCompanyId ? `?companyId=${encodeURIComponent(selectedCompanyId)}` : '';
    apiJson<FirmFact[]>(`/api/vault/facts${query}`)
      .then(list => {
        if (live) setFacts(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (live) setError('Could not load the fact register.');
      });
    apiJson<ProvenProjectCount[]>(`/api/vault/facts/project-counts${query}`)
      .then(list => {
        if (live) setCounts(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        // The count is a helper line; the register itself works without it.
      });
    return () => {
      live = false;
    };
  }, [selectedCompanyId, tick]);

  const company = companies.find(c => c.id === selectedCompanyId);
  const proven = counts.find(c => c.company_id === selectedCompanyId);

  const companyName = (id: string) => {
    const c = companies.find(x => x.id === id);
    return c ? c.short_name || c.legal_name : 'Unknown company';
  };

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      const body = bodyFromForm(form);
      if (form.id) await apiMutate(`/api/vault/facts/${form.id}`, 'PUT', body);
      else await apiMutate('/api/vault/facts', 'POST', { ...body, company_id: form.company_id });
      setForm(null);
      reload();
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not save the fact.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    setConfirmId(null);
    try {
      await apiMutate(`/api/vault/facts/${id}`, 'DELETE');
      reload();
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not delete the fact.');
    }
  };

  return (
    <Panel className="space-y-3 p-4" testId="fact-register">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
          <ClipboardList aria-hidden="true" className="h-4 w-4" /> Fact register
        </h3>
        <Button
          size="sm"
          disabled={!selectedCompanyId}
          onClick={() => {
            setError(null);
            setForm(emptyFactForm(selectedCompanyId ?? ''));
          }}
        >
          <Plus className="h-3.5 w-3.5" /> Add fact
        </Button>
      </div>
      <p className="text-2xs text-ink-muted">
        One value per company, fact, year and status, with the file and page that prove it. These stay on this PC and
        are never sent to an AI.
      </p>
      {company && (
        <p className="text-2xs text-ink-muted" data-testid="fact-company-record">
          From the company record (edit it in the company dialog): {company.legal_name}; turnover{' '}
          {company.annual_turnover_pkr || 'not set'}; signatory {company.authorized_signatory_name || 'not set'}.
          Similar contracts are counted from the projects register: {proven?.with_certificate ?? 0} with a completion
          certificate, {proven?.total ?? 0} in all.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {form && (
        <FactForm
          form={form}
          documents={documents.filter(d => d.company_id === form.company_id)}
          saving={saving}
          onChange={setForm}
          onCancel={() => setForm(null)}
          onSave={save}
        />
      )}
      {facts.length === 0 ? (
        <p className="text-xs text-ink-muted">No facts recorded yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {facts.map(fact => (
            <li key={fact.id} className="flex flex-wrap items-start justify-between gap-2 py-2" data-testid="fact-row">
              <div className="min-w-[14rem] flex-1 space-y-0.5">
                <p className="text-sm text-ink">
                  <span className="font-medium">{fact.label}:</span> {factValueLabel(fact)}
                </p>
                <p className="flex flex-wrap items-center gap-1.5 text-2xs text-ink-muted">
                  <Chip>{companyName(fact.company_id)}</Chip>
                  {fact.period_year != null && (
                    <span>
                      {fact.period_start ? `From ${fact.period_start}, ` : ''}year {fact.period_year}
                    </span>
                  )}
                  {fact.completion !== 'not_applicable' && <span>{FACT_COMPLETION_LABELS[fact.completion]}</span>}
                  {fact.proof_title ? (
                    <span>
                      Proof: {fact.proof_title}
                      {fact.proof_page ? `, page ${fact.proof_page}` : ''}
                    </span>
                  ) : (
                    <Chip tone="warn" title="A claim without proof on file is not counted.">
                      No proof
                    </Chip>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  aria-label={`Edit ${fact.label}`}
                  onClick={() => {
                    setError(null);
                    setForm(formFromFact(fact));
                  }}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                {confirmId === fact.id ? (
                  <Button size="sm" onClick={() => void remove(fact.id)}>
                    Confirm delete
                  </Button>
                ) : (
                  <Button size="sm" aria-label={`Delete ${fact.label}`} onClick={() => setConfirmId(fact.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
