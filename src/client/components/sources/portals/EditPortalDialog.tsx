/** Edit-portal dialog: name and address fields, auto-find, reset to default, login details and delete. */
import { KeyRound, Trash2 } from 'lucide-react';
import type { PortalHealth } from '../../../../shared/types';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../../ui';
import { Field } from '../shared';
import type { PortalEditor } from './usePortalEditor';

export interface EditPortalDialogProps {
  editor: PortalEditor;
  onRequestDelete: (portal: PortalHealth | null) => void;
  onOpenCredentials: (portal: PortalHealth | null) => void;
}

export function EditPortalDialog({ editor, onRequestDelete, onOpenCredentials }: EditPortalDialogProps) {
  const { editing, form, setForm, savingEdit, editError, healing, healMessage, resetting } = editor;
  return (
    <Dialog
      open={Boolean(editing)}
      size="lg"
      onClose={editor.closeEdit}
      title={editing ? `Edit ${editing.portal_name}` : ''}
      footer={
        <div className="flex w-full items-center justify-between">
          <Button
            variant="danger"
            onClick={() => {
              const toDel = editing;
              editor.closeEdit();
              onRequestDelete(toDel);
            }}
          >
            <Trash2 className="h-4 w-4" /> Delete portal
          </Button>
          <div className="flex items-center gap-2">
            <Button onClick={editor.closeEdit} disabled={savingEdit}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={
                savingEdit ||
                !form.portal_name.trim() ||
                (Boolean(editing?.tenders_url || editing?.base_url) && !form.website_url.trim())
              }
              onClick={() => void editor.saveEdit()}
            >
              {savingEdit ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Portal name">
          <input
            value={form.portal_name}
            onChange={e => setForm({ ...form, portal_name: e.target.value })}
            className={FIELD_INPUT_CLASS}
            placeholder="e.g. Punjab PPRA"
          />
        </Field>
        <Field label="Website address">
          <input
            value={form.website_url}
            onChange={e => setForm({ ...form, website_url: e.target.value })}
            className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
            placeholder="https://..."
          />
        </Field>
        <Field
          label="Warn if quiet for more than N days"
          hint="1 to 90 days. Leave blank to learn it from how often this portal posts."
        >
          <input
            type="number"
            min={1}
            max={90}
            step={1}
            inputMode="numeric"
            value={form.quiet_after_days}
            onChange={e => setForm({ ...form, quiet_after_days: e.target.value })}
            className={`${FIELD_INPUT_CLASS} w-32`}
            placeholder="Learned"
          />
        </Field>
        {healMessage && <div className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-ink-muted">{healMessage}</div>}
        {editError && <div className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{editError}</div>}
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={healing || !form.website_url.trim()} onClick={() => void editor.runAutoHealInDialog()}>
            {healing ? 'Searching website…' : 'Auto-find tender page'}
          </Button>
          {editing?.is_builtin !== false && editing?.verified_status !== 'User-added portal' && (
            <Button disabled={resetting} variant="ghost" onClick={() => void editor.resetToDefaultUrl()}>
              {resetting ? 'Resetting…' : 'Reset to default URL'}
            </Button>
          )}
          <Button
            onClick={() => {
              onOpenCredentials(editing);
              editor.closeEdit();
            }}
          >
            <KeyRound className="h-4 w-4" /> Login details
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
