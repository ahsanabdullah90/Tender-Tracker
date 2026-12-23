import { useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  DEGREE_LEVELS,
  DEGREE_LEVEL_LABELS,
  PERSON_AVAILABILITIES,
  PERSON_AVAILABILITY_LABELS,
  type FirmPerson,
  type PersonnelDraft
} from '../../../../../shared/personnelTypes';
import type { KnowledgeBaseItem } from '../../../../../shared/types';
import { Button, FIELD_INPUT_CLASS } from '../../../../ui';
import type { PersonFormValues } from './usePersonnel';

type RoleRow = PersonFormValues['roles'][number];
type DegreeRow = PersonFormValues['degrees'][number];

const blankRole = (): RoleRow => ({ title: '', organization: '', project: '', start_date: null, end_date: null });

/** Starting values: a saved person, a draft from a CV card, or an empty form. */
export function personFormValues(
  companyId: string,
  source?: { person?: FirmPerson; draft?: PersonnelDraft }
): PersonFormValues {
  const s = source?.person ?? source?.draft;
  return {
    ...(source?.person ? { id: source.person.id } : {}),
    company_id: companyId,
    full_name: s?.full_name ?? '',
    degrees: (s?.degrees ?? []).map(d => ({ title: d.title, level: d.level })),
    total_years: s?.total_years ?? null,
    languages: s?.languages ?? [],
    availability: s?.availability ?? 'available',
    cv_item_id: s?.cv_item_id ?? null,
    source_card_id: s?.source_card_id ?? null,
    confirmed: source?.person ? source.person.confirmed === 1 : false,
    notes: s?.notes ?? '',
    roles: (s?.roles ?? []).map(r => ({
      title: r.title,
      organization: r.organization,
      project: r.project,
      start_date: r.start_date,
      end_date: r.end_date
    }))
  };
}

interface PersonFormProps {
  initial: PersonFormValues;
  cvDocuments: KnowledgeBaseItem[];
  saving: boolean;
  fromDraft: boolean;
  onSave: (values: PersonFormValues) => void;
  onCancel: () => void;
}

/** Add, edit or confirm one person. Nothing drafted from a CV card is saved until the operator saves it here. */
export function PersonForm({ initial, cvDocuments, saving, fromDraft, onSave, onCancel }: PersonFormProps) {
  const uid = useId();
  const [v, setV] = useState<PersonFormValues>(initial);
  const [languages, setLanguages] = useState(initial.languages.join(', '));
  const set = <K extends keyof PersonFormValues>(key: K, value: PersonFormValues[K]) =>
    setV(prev => ({ ...prev, [key]: value }));
  const setRole = (idx: number, patch: Partial<RoleRow>) =>
    set(
      'roles',
      v.roles.map((r, i) => (i === idx ? { ...r, ...patch } : r))
    );
  const setDegree = (idx: number, patch: Partial<DegreeRow>) =>
    set(
      'degrees',
      v.degrees.map((d, i) => (i === idx ? { ...d, ...patch } : d))
    );

  const submit = (confirmed: boolean) =>
    onSave({
      ...v,
      confirmed,
      full_name: v.full_name.trim(),
      languages: languages
        .split(/[,;]+/)
        .map(l => l.trim())
        .filter(Boolean)
    });

  const canSave = v.full_name.trim().length > 0 && !saving;
  const label = 'text-2xs font-semibold text-ink-muted';

  return (
    <form
      className="space-y-3 rounded-lg border border-line bg-surface-2 p-3 text-xs"
      aria-label={fromDraft ? 'Review person from CV card' : 'Person details'}
      onSubmit={e => {
        e.preventDefault();
        if (canSave) submit(true);
      }}
    >
      {fromDraft && (
        <p className="rounded bg-accent-soft px-2 py-1.5 text-accent">
          Drafted from a CV card. Check every field against the CV, then confirm. Nothing is saved until you do.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-4">
        <label className="space-y-1 sm:col-span-2">
          <span className={label}>Full name</span>
          <input
            className={FIELD_INPUT_CLASS}
            value={v.full_name}
            onChange={e => set('full_name', e.target.value)}
            required
          />
        </label>
        <label className="space-y-1">
          <span className={label}>Total years of experience</span>
          <input
            type="number"
            min={0}
            max={70}
            step="0.5"
            className={FIELD_INPUT_CLASS}
            value={v.total_years ?? ''}
            onChange={e => set('total_years', e.target.value === '' ? null : Number(e.target.value))}
          />
        </label>
        <label className="space-y-1">
          <span className={label}>Availability</span>
          <select
            className={FIELD_INPUT_CLASS}
            value={v.availability}
            onChange={e => set('availability', e.target.value)}
          >
            {PERSON_AVAILABILITIES.map(a => (
              <option key={a} value={a}>
                {PERSON_AVAILABILITY_LABELS[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className={label}>Languages (comma separated)</span>
          <input className={FIELD_INPUT_CLASS} value={languages} onChange={e => setLanguages(e.target.value)} />
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className={label}>CV file</span>
          <select
            className={FIELD_INPUT_CLASS}
            value={v.cv_item_id ?? ''}
            onChange={e => set('cv_item_id', e.target.value || null)}
          >
            <option value="">No CV file linked</option>
            {cvDocuments.map(d => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="space-y-2">
        <legend className={label}>Degrees</legend>
        {v.degrees.map((d, i) => (
          <div key={`${uid}-d${i}`} className="flex flex-wrap items-center gap-2">
            <input
              aria-label={`Degree ${i + 1}`}
              className={`${FIELD_INPUT_CLASS} min-w-[14rem] flex-1`}
              placeholder="e.g. MSc Environmental Engineering"
              value={d.title}
              onChange={e => setDegree(i, { title: e.target.value })}
            />
            <select
              aria-label={`Degree ${i + 1} level`}
              className={`${FIELD_INPUT_CLASS} w-auto`}
              value={d.level}
              onChange={e => setDegree(i, { level: e.target.value })}
            >
              <option value="">Detect from text</option>
              {DEGREE_LEVELS.filter(l => l !== 'none').map(l => (
                <option key={l} value={l}>
                  {DEGREE_LEVEL_LABELS[l]}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              type="button"
              aria-label={`Remove degree ${i + 1}`}
              onClick={() =>
                set(
                  'degrees',
                  v.degrees.filter((_, k) => k !== i)
                )
              }
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
        <Button size="sm" type="button" onClick={() => set('degrees', [...v.degrees, { title: '', level: '' }])}>
          <Plus className="h-3.5 w-3.5" />
          Add degree
        </Button>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className={label}>Positions held</legend>
        {v.roles.map((r, i) => (
          <div key={`${uid}-r${i}`} className="grid gap-2 sm:grid-cols-6">
            <input
              aria-label={`Position ${i + 1} title`}
              className={`${FIELD_INPUT_CLASS} sm:col-span-2`}
              placeholder="Position, e.g. Team Leader"
              value={r.title}
              onChange={e => setRole(i, { title: e.target.value })}
            />
            <input
              aria-label={`Position ${i + 1} organization`}
              className={FIELD_INPUT_CLASS}
              placeholder="Organization"
              value={r.organization}
              onChange={e => setRole(i, { organization: e.target.value })}
            />
            <input
              aria-label={`Position ${i + 1} project`}
              className={FIELD_INPUT_CLASS}
              placeholder="Project"
              value={r.project}
              onChange={e => setRole(i, { project: e.target.value })}
            />
            <input
              type="date"
              aria-label={`Position ${i + 1} start date`}
              className={FIELD_INPUT_CLASS}
              value={r.start_date ?? ''}
              onChange={e => setRole(i, { start_date: e.target.value || null })}
            />
            <div className="flex items-center gap-1">
              <input
                type="date"
                aria-label={`Position ${i + 1} end date (empty means current)`}
                className={FIELD_INPUT_CLASS}
                value={r.end_date ?? ''}
                onChange={e => setRole(i, { end_date: e.target.value || null })}
              />
              <Button
                size="sm"
                type="button"
                aria-label={`Remove position ${i + 1}`}
                onClick={() =>
                  set(
                    'roles',
                    v.roles.filter((_, k) => k !== i)
                  )
                }
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        ))}
        <Button size="sm" type="button" onClick={() => set('roles', [...v.roles, blankRole()])}>
          <Plus className="h-3.5 w-3.5" />
          Add position
        </Button>
      </fieldset>

      <label className="block space-y-1">
        <span className={label}>Notes</span>
        <textarea className={FIELD_INPUT_CLASS} rows={2} value={v.notes} onChange={e => set('notes', e.target.value)} />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" type="submit" disabled={!canSave}>
          Save and confirm
        </Button>
        <Button size="sm" type="button" disabled={!canSave} onClick={() => submit(false)}>
          Save as draft
        </Button>
        <Button size="sm" type="button" onClick={onCancel}>
          Cancel
        </Button>
        <span className="text-2xs text-ink-muted">Only confirmed people are matched to RFP positions.</span>
      </div>
    </form>
  );
}
