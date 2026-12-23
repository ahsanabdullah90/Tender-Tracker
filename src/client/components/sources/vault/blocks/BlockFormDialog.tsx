/** Firm Vault approved text library: the add / edit form for one reusable text block (S4). */
import { CONTENT_BLOCK_SECTION_LABELS, CONTENT_BLOCK_SECTION_TYPES } from '../../../../../shared/contentBlocks';
import type { ContentBlockSectionType } from '../../../../../shared/contentBlocks';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../../../ui';
import { Field } from '../../shared';

export interface BlockFormState {
  title: string;
  body: string;
  section_type: ContentBlockSectionType;
  sector: string;
  buyer: string;
}

export const emptyBlockForm = (): BlockFormState => ({
  title: '',
  body: '',
  section_type: 'methodology',
  sector: '',
  buyer: ''
});

export interface BlockFormDialogProps {
  open: boolean;
  mode: 'add' | 'edit';
  saving: boolean;
  error: string | null;
  form: BlockFormState;
  onChange: (form: BlockFormState) => void;
  onCancel: () => void;
  onSave: () => void;
}

export function BlockFormDialog({ open, mode, saving, error, form, onChange, onCancel, onSave }: BlockFormDialogProps) {
  const set = <K extends keyof BlockFormState>(key: K, value: BlockFormState[K]) => onChange({ ...form, [key]: value });

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!saving) onCancel();
      }}
      title={mode === 'add' ? 'Add approved text' : 'Edit approved text'}
      subtitle={
        mode === 'edit'
          ? 'Changing the title, text or tags withdraws the approval. Approve the text again after you have read it.'
          : 'The text starts unapproved. Proposal drafting reuses it only after you approve it.'
      }
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={onSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save text'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label="Title">
            <input
              value={form.title}
              onChange={e => set('title', e.target.value)}
              placeholder="e.g. Our approach to software development"
              className={FIELD_INPUT_CLASS}
            />
          </Field>
        </div>
        <Field label="Section it belongs to">
          <select
            value={form.section_type}
            onChange={e => set('section_type', e.target.value as ContentBlockSectionType)}
            className={FIELD_INPUT_CLASS}
          >
            {CONTENT_BLOCK_SECTION_TYPES.map(type => (
              <option key={type} value={type}>
                {CONTENT_BLOCK_SECTION_LABELS[type]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Sector (leave empty for any)">
          <input
            value={form.sector}
            onChange={e => set('sector', e.target.value)}
            placeholder="e.g. Education"
            className={FIELD_INPUT_CLASS}
          />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Buyer (leave empty for any; a named buyer limits the text to that buyer's tenders)">
            <input
              value={form.buyer}
              onChange={e => set('buyer', e.target.value)}
              placeholder="e.g. Higher Education Department"
              className={FIELD_INPUT_CLASS}
            />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Text to reuse">
            <textarea
              value={form.body}
              onChange={e => set('body', e.target.value)}
              rows={9}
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
