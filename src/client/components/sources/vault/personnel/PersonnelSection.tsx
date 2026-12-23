import { useState } from 'react';
import { Check, Pencil, Plus, Sparkles, Trash2, Users } from 'lucide-react';
import {
  DEGREE_LEVEL_LABELS,
  PERSON_AVAILABILITY_LABELS,
  type FirmPerson,
  type PersonnelDraft
} from '../../../../../shared/personnelTypes';
import type { KnowledgeBaseItem } from '../../../../../shared/types';
import { Button, Chip, Panel } from '../../../../ui';
import { PersonForm, personFormValues } from './PersonForm';
import { usePersonnel, type PersonFormValues } from './usePersonnel';

type Editing = { initial: PersonFormValues; fromDraft: boolean } | null;

function highestDegreeLabel(person: FirmPerson): string {
  const order = ['phd', 'masters', 'bachelors', 'diploma', 'none'] as const;
  for (const level of order) {
    const found = person.degrees.find(d => d.level === level);
    if (found) return found.title || DEGREE_LEVEL_LABELS[level];
  }
  return 'No degree recorded';
}

/**
 * Firm Vault personnel database (V2): the company's experts with degrees, years and positions held. People drafted
 * from CV cards are only suggestions until the operator saves them; only confirmed people feed the RFP matching and
 * the TECH-5/6 team forms.
 */
export function PersonnelSection({ companyId, documents }: { companyId: string; documents: KnowledgeBaseItem[] }) {
  const { people, drafts, loading, error, save, setConfirmed, remove } = usePersonnel(companyId);
  const [editing, setEditing] = useState<Editing>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const cvDocuments = documents.filter(d => d.company_id === companyId && d.doc_kind === 'cv');

  const startNew = () => setEditing({ initial: personFormValues(companyId), fromDraft: false });
  const startEdit = (person: FirmPerson) =>
    setEditing({ initial: personFormValues(companyId, { person }), fromDraft: false });
  const startDraft = (draft: PersonnelDraft) =>
    setEditing({ initial: personFormValues(companyId, { draft }), fromDraft: true });

  const handleSave = async (values: PersonFormValues) => {
    setSaving(true);
    const saved = await save(values);
    setSaving(false);
    if (saved) setEditing(null);
  };

  return (
    <Panel className="space-y-3 p-4" data-testid="vault-personnel-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-bold">Personnel (experts and key staff)</h2>
          <Chip>{people.filter(p => p.confirmed === 1).length} confirmed</Chip>
        </div>
        <Button size="sm" onClick={startNew} disabled={Boolean(editing)}>
          <Plus className="h-3.5 w-3.5" />
          Add person
        </Button>
      </div>

      {error && (
        <div role="alert" className="rounded bg-danger-soft px-2.5 py-1.5 text-xs font-medium text-danger">
          {error}
        </div>
      )}

      {editing && (
        <PersonForm
          key={editing.initial.id ?? editing.initial.source_card_id ?? 'new'}
          initial={editing.initial}
          cvDocuments={cvDocuments}
          saving={saving}
          fromDraft={editing.fromDraft}
          onSave={values => void handleSave(values)}
          onCancel={() => setEditing(null)}
        />
      )}

      {drafts.length > 0 && !editing && (
        <div className="space-y-1.5 rounded-lg border border-dashed border-accent/50 bg-accent-soft/40 p-3 text-xs">
          <div className="flex items-center gap-1.5 font-bold text-accent">
            <Sparkles className="h-3.5 w-3.5" />
            Suggested from CV cards ({drafts.length})
          </div>
          <ul className="space-y-1">
            {drafts.map(d => (
              <li key={d.source_card_id ?? d.full_name} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-semibold text-ink">{d.full_name}</span>
                  <span className="text-ink-muted">
                    {d.total_years != null ? ` · ${d.total_years} years` : ''}
                    {d.roles[0] ? ` · ${d.roles[0].title}` : ''}
                    {d.card_verified ? ' · CV card verified' : ' · CV card not verified yet'}
                  </span>
                </span>
                <Button size="sm" onClick={() => startDraft(d)} aria-label={`Review ${d.full_name}`}>
                  Review and confirm
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {people.length === 0 && !loading ? (
        <p className="text-xs text-ink-muted">
          No people yet. Add an expert, or use the suggestions from your CV cards when they appear.
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {people.map(p => (
            <li key={p.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-xs">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-ink">{p.full_name}</span>
                  <Chip tone={p.confirmed === 1 ? 'ok' : 'warn'}>{p.confirmed === 1 ? 'Confirmed' : 'Draft'}</Chip>
                  {p.availability !== 'available' && <Chip>{PERSON_AVAILABILITY_LABELS[p.availability]}</Chip>}
                </div>
                <div className="text-ink-muted">
                  {highestDegreeLabel(p)}
                  {p.total_years != null ? ` · ${p.total_years} years` : ' · years not recorded'}
                  {p.roles.length > 0
                    ? ` · ${p.roles
                        .map(r => r.title)
                        .slice(0, 3)
                        .join(', ')}`
                    : ''}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  aria-label={`Edit ${p.full_name}`}
                  onClick={() => startEdit(p)}
                  disabled={Boolean(editing)}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                {p.confirmed === 0 && (
                  <Button size="sm" aria-label={`Confirm ${p.full_name}`} onClick={() => void setConfirmed(p.id, true)}>
                    <Check className="h-3.5 w-3.5" />
                    Confirm
                  </Button>
                )}
                {p.confirmed === 1 && (
                  <Button
                    size="sm"
                    aria-label={`Unconfirm ${p.full_name}`}
                    onClick={() => void setConfirmed(p.id, false)}
                  >
                    Unconfirm
                  </Button>
                )}
                {confirmDeleteId === p.id ? (
                  <>
                    <span className="font-semibold text-danger">Delete {p.full_name}?</span>
                    <Button
                      size="sm"
                      variant="danger"
                      aria-label={`Yes, delete ${p.full_name}`}
                      onClick={() => {
                        setConfirmDeleteId(null);
                        void remove(p.id);
                      }}
                    >
                      Yes, delete
                    </Button>
                    <Button size="sm" onClick={() => setConfirmDeleteId(null)}>
                      No
                    </Button>
                  </>
                ) : (
                  <Button size="sm" aria-label={`Delete ${p.full_name}`} onClick={() => setConfirmDeleteId(p.id)}>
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
