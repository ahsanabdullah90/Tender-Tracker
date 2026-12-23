/** Firm Vault projects register (V1): confirmed past projects, plus drafts suggested from project cards. */
import { useCallback, useEffect, useState } from 'react';
import { Briefcase, Pencil, Plus, Trash2, Wand2 } from 'lucide-react';
import type { FirmProject, FirmProjectSuggestion } from '../../../../../shared/firmProjects';
import { FIRM_PROJECT_ROLE_LABELS } from '../../../../../shared/firmProjects';
import { asErrorLike } from '../../../../../shared/errors';
import type { CompanyProfile, KnowledgeBaseItem } from '../../../../../shared/types';
import { Button, Chip, Panel } from '../../../../ui';
import { apiJson, apiMutate } from '../../../../utils/apiClient';
import { formatDate } from '../../../../utils/format';
import { ProjectFormDialog } from './ProjectFormDialog';
import {
  emptyProjectForm,
  formFromDraft,
  formFromProject,
  projectBodyFromForm,
  type ProjectFormState
} from './projectFormState';

export interface ProjectsRegisterPanelProps {
  companies: CompanyProfile[];
  documents: KnowledgeBaseItem[];
  selectedCompanyId: string | null;
}

interface FormTarget {
  mode: 'add' | 'edit' | 'confirm';
  id?: string;
  missing: string[];
}

const money = (n: number) => `PKR ${(n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 })}M`;

export function ProjectsRegisterPanel({ companies, documents, selectedCompanyId }: ProjectsRegisterPanelProps) {
  const [projects, setProjects] = useState<FirmProject[]>([]);
  const [suggestions, setSuggestions] = useState<FirmProjectSuggestion[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [target, setTarget] = useState<FormTarget | null>(null);
  const [form, setForm] = useState<ProjectFormState>(emptyProjectForm(''));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);

  const [reloadTick, setReloadTick] = useState(0);
  const load = useCallback(() => setReloadTick(n => n + 1), []);

  useEffect(() => {
    let live = true;
    const query = selectedCompanyId ? `?companyId=${encodeURIComponent(selectedCompanyId)}` : '';
    Promise.all([
      apiJson<{ projects: FirmProject[] }>(`/api/vault/projects${query}`),
      apiJson<{ suggestions: FirmProjectSuggestion[] }>(`/api/vault/projects/suggestions${query}`)
    ])
      .then(([list, suggested]) => {
        if (!live) return;
        setProjects(Array.isArray(list?.projects) ? list.projects : []);
        setSuggestions(Array.isArray(suggested?.suggestions) ? suggested.suggestions : []);
      })
      .catch(() => {
        if (live) setMessage('Could not load the projects register.');
      });
    return () => {
      live = false;
    };
  }, [selectedCompanyId, reloadTick]);
  const companyName = (id: string) => {
    const c = companies.find(x => x.id === id);
    return c ? c.short_name || c.legal_name : 'Unknown company';
  };

  const openForm = (next: FormTarget, state: ProjectFormState) => {
    setFormError(null);
    setForm(state);
    setTarget(next);
  };

  const save = async () => {
    if (!target) return;
    const parsed = projectBodyFromForm(form);
    if ('error' in parsed) return setFormError(parsed.error);
    setSaving(true);
    try {
      if (target.mode === 'edit' && target.id) {
        const { company_id: _company, source_card_id: _card, ...rest } = parsed.body;
        await apiMutate(`/api/vault/projects/${target.id}`, 'PUT', rest);
      } else {
        await apiMutate('/api/vault/projects', 'POST', parsed.body);
      }
      setTarget(null);
      setMessage(target.mode === 'edit' ? 'Project updated.' : 'Project saved to the register.');
      load();
    } catch (err) {
      setFormError(asErrorLike(err)?.message || 'Could not save the project.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (project: FirmProject) => {
    setBusyDeleteId(project.id);
    try {
      await apiMutate(`/api/vault/projects/${project.id}`, 'DELETE');
      load();
    } catch {
      setMessage('Could not delete the project.');
    } finally {
      setBusyDeleteId(null);
    }
  };

  const defaultCompany = selectedCompanyId ?? companies[0]?.id ?? '';

  return (
    <Panel className="p-4 space-y-3" aria-label="Projects register">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Briefcase className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-bold">Projects register</h2>
          <Chip>{projects.length} confirmed</Chip>
        </div>
        <Button
          size="sm"
          disabled={!defaultCompany}
          onClick={() => openForm({ mode: 'add', missing: [] }, emptyProjectForm(defaultCompany))}
        >
          <Plus className="h-3.5 w-3.5" />
          Add project
        </Button>
      </div>
      <p className="text-xs text-ink-muted">
        Past projects you have confirmed. The similar-experience form and the best-projects list use only these.
      </p>
      {message && (
        <p role="status" className="text-xs font-semibold text-accent">
          {message}
        </p>
      )}

      {suggestions.length > 0 && (
        <div className="space-y-2 rounded-lg border border-line bg-surface-2 p-3">
          <div className="flex items-center gap-2 text-xs font-bold">
            <Wand2 className="h-3.5 w-3.5 text-accent" />
            Suggested from your project cards ({suggestions.length})
          </div>
          <ul className="divide-y divide-line">
            {suggestions.map(s => (
              <li key={s.source_card_id} className="flex items-center justify-between gap-3 py-2 text-xs">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{s.card_title}</div>
                  <div className="text-ink-muted">
                    {companyName(s.draft.company_id)}
                    {s.missing.length > 0 ? ` · missing: ${s.missing.join(', ')}` : ''}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Review and confirm ${s.card_title}`}
                  onClick={() => openForm({ mode: 'confirm', missing: s.missing }, formFromDraft(s.draft))}
                >
                  Review and confirm
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {projects.length === 0 ? (
        <p className="text-xs text-ink-muted">
          No confirmed projects yet. Add one by hand, or review the suggestions from your project cards.
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {projects.map(p => (
            <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
              <div className="min-w-0 space-y-1">
                <div className="truncate font-semibold">{p.title}</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Chip>{companyName(p.company_id)}</Chip>
                  <Chip>{FIRM_PROJECT_ROLE_LABELS[p.role]}</Chip>
                  {p.value_pkr != null && <Chip>{money(p.value_pkr)}</Chip>}
                  {p.end_date && <Chip>Completed {formatDate(new Date(`${p.end_date}T00:00:00`).getTime())}</Chip>}
                  {p.certificate_item_id && <Chip tone="ok">Certificate on file</Chip>}
                </div>
                <div className="text-ink-muted">
                  {[p.client, p.funder, p.sector, p.province].filter(Boolean).join(' · ')}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-label={`Edit project ${p.title}`}
                  onClick={() => openForm({ mode: 'edit', id: p.id, missing: [] }, formFromProject(p))}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={`Delete project ${p.title}`}
                  disabled={busyDeleteId === p.id}
                  onClick={() => void remove(p)}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <ProjectFormDialog
        open={target !== null}
        mode={target?.mode ?? 'add'}
        saving={saving}
        error={formError}
        form={form}
        missing={target?.missing ?? []}
        companies={companies}
        documents={documents}
        onChange={setForm}
        onCancel={() => setTarget(null)}
        onSave={() => void save()}
      />
    </Panel>
  );
}
