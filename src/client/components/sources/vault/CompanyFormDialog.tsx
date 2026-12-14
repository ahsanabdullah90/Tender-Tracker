/** Firm Vault add/edit company dialog: landscape registration sections plus logo and letterhead uploads. */
import { useId } from 'react';
import { Upload, X } from 'lucide-react';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../../ui';
import { SECTION_LABEL_CLASS } from '../../../ui/panels';
import { fileToBase64 } from '../../../utils/format';
import { Field } from '../shared';

export const MAX_VAULT_UPLOAD_BYTES = 10 * 1024 * 1024;

export const EMPTY_COMPANY_FORM = {
  legal_name: '',
  short_name: '',
  ntn: '',
  sales_tax_regs: '',
  secp_no: '',
  pec_pseb_regs: '',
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

interface FilePickerProps {
  label: string;
  hint: string;
  accept: string;
  ariaLabel: string;
  kindLabel: string;
  selected: FileUpload | null;
  onSelect: (upload: FileUpload | null) => void;
  onError: (message: string) => void;
}

function FilePicker({ label, hint, accept, ariaLabel, kindLabel, selected, onSelect, onError }: FilePickerProps) {
  const inputId = useId();
  return (
    <Field label={label}>
      <div className="flex items-center gap-3 rounded-lg border border-dashed border-line bg-surface-2 px-3 py-2.5">
        <label
          htmlFor={inputId}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-surface-2"
        >
          <Upload aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
          {selected ? 'Replace file' : 'Choose file'}
        </label>
        <input
          id={inputId}
          type="file"
          accept={accept}
          aria-label={ariaLabel}
          className="sr-only"
          onChange={async e => {
            const f = e.target.files?.[0];
            if (!f) return;
            if (f.size > MAX_VAULT_UPLOAD_BYTES) {
              onError(`"${f.name}" exceeds the 10 MB limit.`);
              return;
            }
            try {
              onSelect({ filename: f.name, base64: await fileToBase64(f) });
            } catch {
              onError(`Could not read ${kindLabel} file.`);
            }
          }}
        />
        <div className="min-w-0 flex-1">
          {selected ? (
            <span className="block truncate text-xs font-medium text-ok">Selected: {selected.filename}</span>
          ) : (
            <span className="block truncate text-xs text-ink-muted">{hint}</span>
          )}
        </div>
        {selected && (
          <button
            type="button"
            aria-label={`Clear ${kindLabel}`}
            onClick={() => onSelect(null)}
            className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-ink-muted hover:bg-surface hover:text-ink"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </Field>
  );
}

export interface CompanyFormDialogProps {
  open: boolean;
  editing: boolean;
  saving: boolean;
  form: CompanyFormValues;
  onFormChange: (next: CompanyFormValues) => void;
  logoUpload: FileUpload | null;
  onLogoUpload: (upload: FileUpload | null) => void;
  letterheadUpload: FileUpload | null;
  onLetterheadUpload: (upload: FileUpload | null) => void;
  onError: (message: string) => void;
  onCancel: () => void;
  onSave: () => void;
}

export function CompanyFormDialog(props: CompanyFormDialogProps) {
  const { open, editing, saving, form, onFormChange, onCancel, onSave, onError } = props;
  const setField = (key: keyof CompanyFormValues, value: string) => onFormChange({ ...form, [key]: value });

  return (
    <Dialog
      open={open}
      size="xl"
      onClose={() => {
        if (!saving) onCancel();
      }}
      title={editing ? 'Edit company' : 'Add company'}
      subtitle="Company identity, statutory registrations, authorized signatory, and proposal branding."
      footer={
        <>
          <Button onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={saving || !form.legal_name.trim() || !form.short_name.trim()}
            onClick={onSave}
          >
            {saving ? 'Saving…' : editing ? 'Update company' : 'Save company'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <section>
          <h3 className={`mb-2.5 ${SECTION_LABEL_CLASS}`}>Company identity</h3>
          <div className="grid items-end gap-3 md:grid-cols-3">
            <div className="md:col-span-2">
              <Field label="Legal name *">
                <input
                  value={form.legal_name}
                  onChange={e => setField('legal_name', e.target.value)}
                  placeholder="e.g. DNK Education Services (Pvt.) Ltd."
                  className={FIELD_INPUT_CLASS}
                />
              </Field>
            </div>
            <Field label="Short name *">
              <input
                value={form.short_name}
                onChange={e => setField('short_name', e.target.value)}
                placeholder="e.g. DNK"
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <div className="md:col-span-3">
              <Field label="Registered address">
                <input
                  value={form.registered_address}
                  onChange={e => setField('registered_address', e.target.value)}
                  placeholder="Office, street, city, province"
                  className={FIELD_INPUT_CLASS}
                />
              </Field>
            </div>
          </div>
        </section>

        <section className="border-t border-line pt-4">
          <h3 className={`mb-2.5 ${SECTION_LABEL_CLASS}`}>Tax &amp; statutory registrations</h3>
          <div className="grid items-end gap-3 md:grid-cols-3">
            <Field label="NTN">
              <input
                value={form.ntn}
                onChange={e => setField('ntn', e.target.value)}
                placeholder="e.g. 1234567-8"
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <Field label="Sales tax (GST, PST, SRB, KPRA)">
              <input
                value={form.sales_tax_regs}
                onChange={e => setField('sales_tax_regs', e.target.value)}
                placeholder="e.g. PRA, SRB, KPRA"
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <Field label="SECP No">
              <input
                value={form.secp_no}
                onChange={e => setField('secp_no', e.target.value)}
                placeholder="e.g. 0123456"
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <div className="md:col-span-2">
              <Field label="PEC / PSEB Registrations">
                <input
                  value={form.pec_pseb_regs}
                  onChange={e => setField('pec_pseb_regs', e.target.value)}
                  placeholder="e.g. PEC C-4 (EE11, CE10), PSEB"
                  className={FIELD_INPUT_CLASS}
                />
              </Field>
            </div>
            <Field label="Annual turnover (PKR)">
              <input
                value={form.annual_turnover_pkr}
                onChange={e => setField('annual_turnover_pkr', e.target.value)}
                placeholder="e.g. 250,000,000"
                className={FIELD_INPUT_CLASS}
              />
            </Field>
          </div>
        </section>

        <section className="border-t border-line pt-4">
          <h3 className={`mb-2.5 ${SECTION_LABEL_CLASS}`}>Authorized signatory</h3>
          <div className="grid items-end gap-3 md:grid-cols-2">
            <Field label="Authorized signatory name">
              <input
                value={form.authorized_signatory_name}
                onChange={e => setField('authorized_signatory_name', e.target.value)}
                placeholder="e.g. Nadeem Kiani"
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <Field label="Signatory designation">
              <input
                value={form.authorized_signatory_designation}
                onChange={e => setField('authorized_signatory_designation', e.target.value)}
                placeholder="e.g. Executive Director"
                className={FIELD_INPUT_CLASS}
              />
            </Field>
          </div>
        </section>

        <section className="border-t border-line pt-4">
          <h3 className={`mb-2.5 ${SECTION_LABEL_CLASS}`}>Brand assets</h3>
          <div className="grid gap-3 md:grid-cols-2">
            <FilePicker
              label="Company logo (.png or .jpg)"
              hint="PNG or JPG up to 10 MB"
              accept=".png,.jpg,.jpeg"
              ariaLabel="Upload company logo"
              kindLabel="logo"
              selected={props.logoUpload}
              onSelect={props.onLogoUpload}
              onError={onError}
            />
            <FilePicker
              label="Letterhead template (.docx or .png)"
              hint="DOCX, PNG, or JPG up to 10 MB"
              accept=".docx,.png,.jpg,.jpeg"
              ariaLabel="Upload letterhead"
              kindLabel="letterhead"
              selected={props.letterheadUpload}
              onSelect={props.onLetterheadUpload}
              onError={onError}
            />
          </div>
        </section>
      </div>
    </Dialog>
  );
}
