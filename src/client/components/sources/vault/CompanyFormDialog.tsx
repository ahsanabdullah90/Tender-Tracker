/** Firm Vault add/edit company dialog: registration fields plus logo and letterhead uploads. */
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../../ui';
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

const TEXT_FIELDS: { key: keyof CompanyFormValues; label: string }[] = [
  { key: 'legal_name', label: 'Legal name *' },
  { key: 'short_name', label: 'Short name *' },
  { key: 'ntn', label: 'NTN' },
  { key: 'sales_tax_regs', label: 'Sales tax registrations (GST, PST, SRB, KPRA)' },
  { key: 'secp_no', label: 'SECP No' },
  { key: 'pec_pseb_regs', label: 'PEC / PSEB Registrations' },
  { key: 'annual_turnover_pkr', label: 'Annual turnover (PKR)' },
  { key: 'authorized_signatory_name', label: 'Authorized signatory name' },
  { key: 'authorized_signatory_designation', label: 'Signatory designation' },
  { key: 'registered_address', label: 'Registered address' }
];

interface FilePickerProps {
  label: string;
  accept: string;
  ariaLabel: string;
  kindLabel: string;
  selected: FileUpload | null;
  onSelect: (upload: FileUpload) => void;
  onError: (message: string) => void;
}

function FilePicker({ label, accept, ariaLabel, kindLabel, selected, onSelect, onError }: FilePickerProps) {
  return (
    <Field label={label}>
      <input
        type="file"
        accept={accept}
        aria-label={ariaLabel}
        className="block w-full text-xs text-ink-muted"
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
      {selected && <span className="mt-1 block text-2xs text-ok">Selected: {selected.filename}</span>}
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
  onLogoUpload: (upload: FileUpload) => void;
  letterheadUpload: FileUpload | null;
  onLetterheadUpload: (upload: FileUpload) => void;
  onError: (message: string) => void;
  onCancel: () => void;
  onSave: () => void;
}

export function CompanyFormDialog(props: CompanyFormDialogProps) {
  const { open, editing, saving, form, onFormChange, onCancel, onSave, onError } = props;
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!saving) onCancel();
      }}
      title={editing ? 'Edit company' : 'Add company'}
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
      <div className="grid gap-3 sm:grid-cols-2">
        {TEXT_FIELDS.map(({ key, label }) => (
          <Field key={key} label={label}>
            <input
              value={form[key]}
              onChange={e => onFormChange({ ...form, [key]: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
        ))}
        <FilePicker
          label="Company logo (.png or .jpg)"
          accept=".png,.jpg,.jpeg"
          ariaLabel="Upload company logo"
          kindLabel="logo"
          selected={props.logoUpload}
          onSelect={props.onLogoUpload}
          onError={onError}
        />
        <FilePicker
          label="Letterhead template (.docx or .png)"
          accept=".docx,.png,.jpg,.jpeg"
          ariaLabel="Upload letterhead"
          kindLabel="letterhead"
          selected={props.letterheadUpload}
          onSelect={props.onLetterheadUpload}
          onError={onError}
        />
      </div>
    </Dialog>
  );
}
