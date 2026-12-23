/** Firm Vault projects register: the add / edit / confirm form for one project (V1). */
import type { CompanyProfile, KnowledgeBaseItem } from '../../../../../shared/types';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../../../ui';
import { Field } from '../../shared';
import { ROLE_OPTIONS, type ProjectFormState } from './projectFormState';

export interface ProjectFormDialogProps {
  open: boolean;
  /** `confirm` when the form was filled from a card suggestion: nothing is saved until the operator confirms. */
  mode: 'add' | 'edit' | 'confirm';
  saving: boolean;
  error: string | null;
  form: ProjectFormState;
  /** Facts the card did not hold, shown as a reminder in confirm mode. */
  missing: string[];
  companies: CompanyProfile[];
  documents: KnowledgeBaseItem[];
  onChange: (form: ProjectFormState) => void;
  onCancel: () => void;
  onSave: () => void;
}

const TITLES = { add: 'Add a project', edit: 'Edit project', confirm: 'Confirm project' } as const;

export function ProjectFormDialog({
  open,
  mode,
  saving,
  error,
  form,
  missing,
  companies,
  documents,
  onChange,
  onCancel,
  onSave
}: ProjectFormDialogProps) {
  const set = <K extends keyof ProjectFormState>(key: K, value: ProjectFormState[K]) =>
    onChange({ ...form, [key]: value });
  const text = (key: keyof ProjectFormState, label: string, placeholder = '') => (
    <Field label={label}>
      <input
        value={String(form[key] ?? '')}
        onChange={e => set(key, e.target.value as never)}
        placeholder={placeholder}
        className={FIELD_INPUT_CLASS}
      />
    </Field>
  );
  const certificates = documents.filter(d => d.company_id === form.company_id);

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!saving) onCancel();
      }}
      title={TITLES[mode]}
      subtitle={
        mode === 'confirm'
          ? 'Filled in from a project card. Check each fact against the document, then save. Nothing is saved until you do.'
          : 'Facts you can show a client. The RFP form and the best-projects list use only what is written here.'
      }
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={onSave} disabled={saving}>
            {saving ? 'Saving…' : mode === 'confirm' ? 'Confirm and save' : 'Save project'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {mode === 'confirm' && missing.length > 0 && (
          <p role="note" className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs sm:col-span-2">
            The card did not say: {missing.join(', ')}. Add them if you have them.
          </p>
        )}
        <Field label="Company">
          <select
            value={form.company_id}
            disabled={mode !== 'add'}
            onChange={e => onChange({ ...form, company_id: e.target.value, certificate_item_id: '' })}
            className={FIELD_INPUT_CLASS}
          >
            {companies.map(c => (
              <option key={c.id} value={c.id}>
                {c.short_name || c.legal_name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Our role">
          <select
            value={form.role}
            onChange={e => set('role', e.target.value as ProjectFormState['role'])}
            className={FIELD_INPUT_CLASS}
          >
            {ROLE_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <div className="sm:col-span-2">
          {text('title', 'Project title', 'e.g. Learning management system for teachers')}
        </div>
        {text('client', 'Client', 'e.g. School Education Department')}
        {text('funder', 'Funder', 'e.g. World Bank')}
        {text('sector', 'Sector', 'e.g. Education')}
        {text('province', 'Province', 'e.g. Khyber Pakhtunkhwa')}
        {text('value', 'Contract value (PKR)', 'e.g. 45,000,000 or 45 million')}
        {text('jv_share_pct', 'JV share % (if a joint venture)', 'e.g. 60')}
        <Field label="Start date">
          <input
            type="date"
            value={form.start_date}
            onChange={e => set('start_date', e.target.value)}
            className={FIELD_INPUT_CLASS}
          />
        </Field>
        <Field label="Completion date">
          <input
            type="date"
            value={form.end_date}
            onChange={e => set('end_date', e.target.value)}
            className={FIELD_INPUT_CLASS}
          />
        </Field>
        {text('reference_no', 'Reference / contract no.')}
        <Field label="Completion certificate (a Vault document)">
          <select
            value={form.certificate_item_id}
            onChange={e => set('certificate_item_id', e.target.value)}
            className={FIELD_INPUT_CLASS}
          >
            <option value="">None</option>
            {certificates.map(d => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </Field>
        <div className="sm:col-span-2">
          <Field label="What was done">
            <textarea
              value={form.description}
              onChange={e => set('description', e.target.value)}
              rows={3}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
        </div>
        {error && (
          <p role="alert" className="text-xs font-semibold text-danger sm:col-span-2">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
