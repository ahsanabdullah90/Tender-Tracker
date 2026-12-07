/** Firm Vault dialogs: document upload, manual knowledge card entry and delete confirmation. */
import { Upload } from 'lucide-react';
import type { KnowledgeCardType, VaultDocumentKind } from '../../../../shared/types';
import { KNOWLEDGE_CARD_TYPES, VAULT_DOCUMENT_KINDS } from '../../../../shared/types';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../../ui';
import { humanizeCode } from '../../../utils/format';
import { Field } from '../shared';

export interface UploadDocumentsDialogProps {
  open: boolean;
  uploading: boolean;
  canUpload: boolean;
  title: string;
  onTitleChange: (value: string) => void;
  kind: VaultDocumentKind;
  onKindChange: (value: VaultDocumentKind) => void;
  onClose: () => void;
  onFiles: (files: File[]) => void;
}

export function UploadDocumentsDialog({
  open,
  uploading,
  canUpload,
  title,
  onTitleChange,
  kind,
  onKindChange,
  onClose,
  onFiles
}: UploadDocumentsDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!uploading) onClose();
      }}
      title="Upload documents"
      subtitle="PDF, Word (.docx), text or Markdown, up to 10 MB each. Choose several files at once if you like."
      footer={
        <Button onClick={onClose} disabled={uploading}>
          Done
        </Button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Document title">
          <input
            value={title}
            onChange={e => onTitleChange(e.target.value)}
            placeholder="e.g. 2025 Solar Proposal"
            className={FIELD_INPUT_CLASS}
          />
        </Field>
        <Field label="Document kind">
          <select
            value={kind}
            onChange={e => onKindChange(e.target.value as VaultDocumentKind)}
            className={FIELD_INPUT_CLASS}
          >
            {VAULT_DOCUMENT_KINDS.map(k => (
              <option key={k} value={k}>
                {humanizeCode(k)}
              </option>
            ))}
          </select>
        </Field>
        <label
          tabIndex={0}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              (e.currentTarget.querySelector('input[type="file"]') as HTMLInputElement | null)?.click();
            }
          }}
          className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-xs font-semibold hover:bg-surface focus:outline-none focus:ring-2 focus:ring-accent sm:col-span-2"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>{uploading ? 'Indexing…' : 'Upload PDF / DOCX'}</span>
          <input
            type="file"
            multiple
            accept=".pdf,.docx,.txt,.md,.png,.jpg,.jpeg,.webp"
            className="sr-only"
            tabIndex={-1}
            disabled={uploading || !canUpload}
            onChange={e => {
              const list = e.target.files ? Array.from(e.target.files) : [];
              if (list.length > 0) onFiles(list);
              e.target.value = '';
            }}
          />
        </label>
      </div>
    </Dialog>
  );
}

export interface CardFormValues {
  cardType: KnowledgeCardType;
  title: string;
  validUntil: string;
  notes: string;
}

export interface AddCardDialogProps {
  open: boolean;
  saving: boolean;
  canSave: boolean;
  values: CardFormValues;
  onChange: (patch: Partial<CardFormValues>) => void;
  onClose: () => void;
  onSave: () => void;
}

export function AddCardDialog({ open, saving, canSave, values, onChange, onClose, onSave }: AddCardDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!saving) onClose();
      }}
      title="Add card"
      subtitle="New cards start unverified. Verify a card to use it in Gap analysis."
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" disabled={saving || !canSave || !values.title.trim()} onClick={onSave}>
            {saving ? 'Adding…' : 'Add card'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Card type">
          <select
            value={values.cardType}
            onChange={e => onChange({ cardType: e.target.value as KnowledgeCardType })}
            className={FIELD_INPUT_CLASS}
          >
            {KNOWLEDGE_CARD_TYPES.map(t => (
              <option key={t} value={t}>
                {humanizeCode(t)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Title or credential *">
          <input
            value={values.title}
            onChange={e => onChange({ title: e.target.value })}
            placeholder="e.g. PEC C4 Registration"
            className={FIELD_INPUT_CLASS}
          />
        </Field>
        <Field label="Valid until (optional)">
          <input
            type="date"
            value={values.validUntil}
            onChange={e => onChange({ validUntil: e.target.value })}
            className={FIELD_INPUT_CLASS}
          />
        </Field>
        <Field label="Summary or metric (optional)">
          <input
            value={values.notes}
            onChange={e => onChange({ notes: e.target.value })}
            placeholder="Contract value, client, experience years, or certificate number"
            className={FIELD_INPUT_CLASS}
          />
        </Field>
      </div>
    </Dialog>
  );
}

export interface VaultDeleteTarget {
  kind: 'company' | 'document' | 'card';
  id: string;
  label: string;
}

export interface ConfirmDeleteDialogProps {
  target: VaultDeleteTarget | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDeleteDialog({ target, busy, onCancel, onConfirm }: ConfirmDeleteDialogProps) {
  return (
    <Dialog
      open={Boolean(target)}
      onClose={() => {
        if (!busy) onCancel();
      }}
      title={`Delete ${target?.kind || 'item'}?`}
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={busy}>
            {busy ? 'Deleting…' : 'Delete'}
          </Button>
        </>
      }
    >
      <p className="text-xs text-ink-muted">
        Are you sure you want to delete <strong className="text-ink">{target?.label}</strong> from Firm Vault?
      </p>
    </Dialog>
  );
}
