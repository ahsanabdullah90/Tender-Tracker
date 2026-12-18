/** Firm Vault add/edit company dialog: role, entity type, dynamic registrations, signatory, and brand assets. */
import { useId, useState } from 'react';
import { ChevronDown, Plus, Trash2, Upload, X } from 'lucide-react';
import {
  ENTITY_TYPE_OPTIONS,
  PEC_CATEGORIES,
  REGISTRATION_AUTHORITY_GROUPS,
  type CompanyRegistration,
  type CustomRegistrationType,
  type EntityType,
  type FirmRole
} from '../../../../shared/types';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../../ui';
import { SECTION_LABEL_CLASS } from '../../../ui/panels';
import { fileToBase64 } from '../../../utils/format';
import { Field } from '../shared';

const ALL_PRESET_AUTHORITIES = REGISTRATION_AUTHORITY_GROUPS.flatMap(g => g.options);

export const MAX_VAULT_UPLOAD_BYTES = 10 * 1024 * 1024;

export const EMPTY_COMPANY_FORM = {
  legal_name: '',
  short_name: '',
  firm_role: 'own_primary' as FirmRole,
  entity_type: '' as EntityType | '',
  registrations: [] as CompanyRegistration[],
  annual_turnover_pkr: '',
  authorized_signatory_name: '',
  authorized_signatory_designation: '',
  registered_address: ''
};
export type CompanyFormValues = typeof EMPTY_COMPANY_FORM;
export interface FileUpload {
  filename: string;
  base64: string;
}

function TextInput(p: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  type?: string;
  onBlur?: (v: string) => void;
  className?: string;
}) {
  const field = (
    <Field label={p.label}>
      <input
        type={p.type ?? 'text'}
        aria-label={p.ariaLabel}
        value={p.value}
        onChange={e => p.onChange(e.target.value)}
        onBlur={p.onBlur ? e => p.onBlur!(e.target.value) : undefined}
        placeholder={p.placeholder}
        className={FIELD_INPUT_CLASS}
      />
    </Field>
  );
  return p.className ? <div className={p.className}>{field}</div> : field;
}

function FilePicker(p: {
  label: string;
  hint: string;
  accept: string;
  ariaLabel: string;
  kindLabel: string;
  selected: FileUpload | null;
  onSelect: (upload: FileUpload | null) => void;
  onError: (message: string) => void;
}) {
  const inputId = useId();
  return (
    <Field label={p.label}>
      <div className="flex items-center gap-3 rounded-lg border border-dashed border-line bg-surface-2 px-3 py-2.5">
        <label
          htmlFor={inputId}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-surface-2"
        >
          <Upload aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
          {p.selected ? 'Replace file' : 'Choose file'}
        </label>
        <input
          id={inputId}
          type="file"
          accept={p.accept}
          aria-label={p.ariaLabel}
          className="sr-only"
          onChange={async e => {
            const f = e.target.files?.[0];
            if (!f) return;
            if (f.size > MAX_VAULT_UPLOAD_BYTES) return p.onError(`"${f.name}" exceeds the 10 MB limit.`);
            try {
              p.onSelect({ filename: f.name, base64: await fileToBase64(f) });
            } catch {
              p.onError(`Could not read ${p.kindLabel} file.`);
            }
          }}
        />
        <span className={`min-w-0 flex-1 truncate text-xs ${p.selected ? 'font-medium text-ok' : 'text-ink-muted'}`}>
          {p.selected ? `Selected: ${p.selected.filename}` : p.hint}
        </span>
        {p.selected && (
          <button
            type="button"
            aria-label={`Clear ${p.kindLabel}`}
            onClick={() => p.onSelect(null)}
            className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-ink-muted hover:bg-surface hover:text-ink"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </Field>
  );
}

function RegistrationsEditor(p: {
  registrations: CompanyRegistration[];
  customRegTypes: CustomRegistrationType[];
  onAddCustomRegType?: (label: string) => Promise<CustomRegistrationType | null>;
  onChange: (next: CompanyRegistration[]) => void;
}) {
  const { registrations, customRegTypes, onAddCustomRegType, onChange } = p;
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});
  const updateReg = (id: string, patch: Partial<CompanyRegistration>) =>
    onChange(registrations.map(r => (r.id === id ? { ...r, ...patch } : r)));
  const addReg = () =>
    onChange([
      ...registrations,
      {
        id: `reg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        authorityKey: 'ntn',
        authorityLabel: 'NTN (FBR)',
        regNo: '',
        pecCategory: null,
        pecCodes: null,
        validUntil: null
      }
    ]);
  const handleAuthority = (regId: string, selectedKey: string) => {
    if (selectedKey === '__other__') {
      return updateReg(regId, {
        authorityKey: 'other',
        authorityLabel: customDrafts[regId] || 'Other',
        pecCategory: null,
        pecCodes: null
      });
    }
    const label =
      ALL_PRESET_AUTHORITIES.find(o => o.key === selectedKey)?.label ??
      customRegTypes.find(c => c.key === selectedKey)?.label ??
      selectedKey;
    updateReg(regId, {
      authorityKey: selectedKey,
      authorityLabel: label,
      ...(selectedKey !== 'pec' ? { pecCategory: null, pecCodes: null } : {})
    });
  };
  const commitCustom = async (regId: string, rawLabel: string) => {
    const label = rawLabel.trim();
    if (!label) return;
    const saved = onAddCustomRegType ? await onAddCustomRegType(label) : null;
    updateReg(
      regId,
      saved
        ? { authorityKey: saved.key, authorityLabel: saved.label }
        : { authorityKey: 'other', authorityLabel: label }
    );
  };

  return (
    <section className="border-t border-line pt-4">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className={SECTION_LABEL_CLASS}>Tax &amp; statutory registrations</h3>
        <Button size="sm" onClick={addReg}>
          <Plus className="h-3.5 w-3.5" />
          Add registration
        </Button>
      </div>
      {registrations.length === 0 ? (
        <p className="text-xs text-ink-muted">
          No registrations added yet. Click &ldquo;Add registration&rdquo; to record NTN, sales tax, SECP, PEC, or
          custom credentials.
        </p>
      ) : (
        <div className="space-y-2">
          {registrations.map(reg => {
            const isCustom =
              reg.authorityKey === 'other' ||
              (!ALL_PRESET_AUTHORITIES.some(o => o.key === reg.authorityKey) &&
                !customRegTypes.some(c => c.key === reg.authorityKey));
            return (
              <div
                key={reg.id}
                className="grid items-end gap-2 rounded-lg border border-line bg-surface-2 p-2.5 md:grid-cols-12"
              >
                <div className="md:col-span-3">
                  <Field label="Authority">
                    <select
                      aria-label="Registration authority"
                      value={isCustom ? '__other__' : reg.authorityKey}
                      onChange={e => handleAuthority(reg.id, e.target.value)}
                      className={FIELD_INPUT_CLASS}
                    >
                      {REGISTRATION_AUTHORITY_GROUPS.map(grp => (
                        <optgroup key={grp.group} label={grp.group}>
                          {grp.options.map(opt => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                      {customRegTypes.length > 0 && (
                        <optgroup label="Custom">
                          {customRegTypes.map(ct => (
                            <option key={ct.key} value={ct.key}>
                              {ct.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <option value="__other__">Other (custom label)</option>
                    </select>
                  </Field>
                </div>
                {isCustom && (
                  <TextInput
                    className="md:col-span-3"
                    label="Custom authority"
                    ariaLabel="Custom authority label"
                    value={customDrafts[reg.id] ?? (reg.authorityLabel === 'Other' ? '' : reg.authorityLabel)}
                    onChange={val => {
                      setCustomDrafts(prev => ({ ...prev, [reg.id]: val }));
                      updateReg(reg.id, { authorityLabel: val || 'Other' });
                    }}
                    onBlur={val => void commitCustom(reg.id, val)}
                    placeholder="e.g. AEDB"
                  />
                )}
                {reg.authorityKey === 'pec' ? (
                  <>
                    <div className="md:col-span-2">
                      <Field label="PEC Category">
                        <select
                          aria-label="PEC Category"
                          value={reg.pecCategory ?? ''}
                          onChange={e => updateReg(reg.id, { pecCategory: e.target.value || null })}
                          className={FIELD_INPUT_CLASS}
                        >
                          <option value="">Category…</option>
                          {PEC_CATEGORIES.map(cat => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </Field>
                    </div>
                    <TextInput
                      className="md:col-span-2"
                      label="Codes"
                      ariaLabel="PEC Codes"
                      value={reg.pecCodes ?? ''}
                      onChange={val => updateReg(reg.id, { pecCodes: val || null })}
                      placeholder="e.g. CE10, EE11"
                    />
                    <TextInput
                      className="md:col-span-2"
                      label="License No."
                      ariaLabel="PEC License No."
                      value={reg.regNo}
                      onChange={val => updateReg(reg.id, { regNo: val })}
                      placeholder="e.g. 12345"
                    />
                  </>
                ) : (
                  <TextInput
                    className={isCustom ? 'md:col-span-3' : 'md:col-span-6'}
                    label="Registration / License No."
                    ariaLabel="Registration No."
                    value={reg.regNo}
                    onChange={val => updateReg(reg.id, { regNo: val })}
                    placeholder="e.g. 1234567-8"
                  />
                )}
                <TextInput
                  className="md:col-span-2"
                  type="date"
                  label="Valid until"
                  ariaLabel="Valid until"
                  value={reg.validUntil ?? ''}
                  onChange={val => updateReg(reg.id, { validUntil: val || null })}
                />
                <div className="flex justify-end md:col-span-1">
                  <button
                    type="button"
                    aria-label={`Remove ${reg.authorityLabel || 'registration'}`}
                    onClick={() => onChange(registrations.filter(r => r.id !== reg.id))}
                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface hover:text-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function CompanyFormDialog(p: {
  open: boolean;
  editing: boolean;
  saving: boolean;
  form: CompanyFormValues;
  customRegTypes?: CustomRegistrationType[];
  onAddCustomRegType?: (label: string) => Promise<CustomRegistrationType | null>;
  onFormChange: (next: CompanyFormValues) => void;
  logoUpload: FileUpload | null;
  onLogoUpload: (upload: FileUpload | null) => void;
  letterheadUpload: FileUpload | null;
  onLetterheadUpload: (upload: FileUpload | null) => void;
  onError: (message: string) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const [brandOverride, setBrandOverride] = useState<{ role: FirmRole; expanded: boolean } | null>(null);
  const brandExpanded =
    brandOverride && brandOverride.role === p.form.firm_role
      ? brandOverride.expanded
      : p.form.firm_role !== 'jv_partner';

  const setField = <K extends keyof CompanyFormValues>(key: K, value: CompanyFormValues[K]) =>
    p.onFormChange({ ...p.form, [key]: value });

  return (
    <Dialog
      open={p.open}
      size="xl"
      onClose={() => !p.saving && p.onCancel()}
      title={p.editing ? 'Edit company' : 'Add company'}
      subtitle="Company identity, statutory registrations, authorized signatory, and proposal branding."
      footer={
        <>
          <Button onClick={p.onCancel} disabled={p.saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={p.saving || !p.form.legal_name.trim() || !p.form.short_name.trim()}
            onClick={p.onSave}
          >
            {p.saving ? 'Saving…' : p.editing ? 'Update company' : 'Save company'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <section>
          <h3 className={`mb-2.5 ${SECTION_LABEL_CLASS}`}>Company identity</h3>
          <div className="grid items-end gap-3 md:grid-cols-3">
            <TextInput
              className="md:col-span-2"
              label="Legal name *"
              value={p.form.legal_name}
              onChange={v => setField('legal_name', v)}
              placeholder="e.g. DNK Education Services (Pvt.) Ltd."
            />
            <TextInput
              label="Short name *"
              value={p.form.short_name}
              onChange={v => setField('short_name', v)}
              placeholder="e.g. DNK"
            />
            <Field label="Company role">
              <select
                aria-label="Company role"
                value={p.form.firm_role}
                onChange={e => setField('firm_role', e.target.value as FirmRole)}
                className={FIELD_INPUT_CLASS}
              >
                <option value="own_primary">Own company — Primary</option>
                <option value="own_sister">Own company — Sister</option>
                <option value="jv_partner">JV Partner</option>
              </select>
            </Field>
            <Field label="Entity type">
              <select
                aria-label="Entity type"
                value={p.form.entity_type}
                onChange={e => setField('entity_type', e.target.value as EntityType | '')}
                className={FIELD_INPUT_CLASS}
              >
                <option value="">Select entity type…</option>
                {ENTITY_TYPE_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
            <TextInput
              label="Annual turnover (PKR)"
              value={p.form.annual_turnover_pkr}
              onChange={v => setField('annual_turnover_pkr', v)}
              placeholder="e.g. 250,000,000"
            />
            <TextInput
              className="md:col-span-3"
              label="Registered address"
              value={p.form.registered_address}
              onChange={v => setField('registered_address', v)}
              placeholder="Office, street, city, province"
            />
          </div>
        </section>

        <RegistrationsEditor
          registrations={p.form.registrations}
          customRegTypes={p.customRegTypes ?? []}
          onAddCustomRegType={p.onAddCustomRegType}
          onChange={next => setField('registrations', next)}
        />

        <section className="border-t border-line pt-4">
          <h3 className={`mb-2.5 ${SECTION_LABEL_CLASS}`}>Authorized signatory</h3>
          <div className="grid items-end gap-3 md:grid-cols-2">
            <TextInput
              label="Authorized signatory name"
              value={p.form.authorized_signatory_name}
              onChange={v => setField('authorized_signatory_name', v)}
              placeholder="e.g. Nadeem Kiani"
            />
            <TextInput
              label="Signatory designation"
              value={p.form.authorized_signatory_designation}
              onChange={v => setField('authorized_signatory_designation', v)}
              placeholder="e.g. Executive Director"
            />
          </div>
        </section>

        <section className="border-t border-line pt-4">
          <button
            type="button"
            onClick={() => setBrandOverride({ role: p.form.firm_role, expanded: !brandExpanded })}
            className="mb-2.5 flex w-full cursor-pointer items-center justify-between text-left"
          >
            <span className={SECTION_LABEL_CLASS}>
              Brand assets {p.form.firm_role === 'jv_partner' ? '(optional for JV partners)' : ''}
            </span>
            <ChevronDown
              className={`h-4 w-4 text-ink-muted transition-transform ${brandExpanded ? '' : '-rotate-90'}`}
            />
          </button>
          {brandExpanded && (
            <div className="grid gap-3 md:grid-cols-2">
              <FilePicker
                label="Company logo (.png or .jpg)"
                hint="PNG or JPG up to 10 MB"
                accept=".png,.jpg,.jpeg"
                ariaLabel="Upload company logo"
                kindLabel="logo"
                selected={p.logoUpload}
                onSelect={p.onLogoUpload}
                onError={p.onError}
              />
              <FilePicker
                label="Letterhead template (.docx or .png)"
                hint="DOCX, PNG, or JPG up to 10 MB"
                accept=".docx,.png,.jpg,.jpeg"
                ariaLabel="Upload letterhead"
                kindLabel="letterhead"
                selected={p.letterheadUpload}
                onSelect={p.onLetterheadUpload}
                onError={p.onError}
              />
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}
