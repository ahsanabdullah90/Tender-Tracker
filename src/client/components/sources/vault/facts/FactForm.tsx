/** The add and edit form of the fact register. */
import {
  FACT_COMPLETIONS,
  FACT_COMPLETION_LABELS,
  FACT_KEY_SUGGESTIONS,
  FACT_UNITS,
  type FactCompletion,
  type FactUnit
} from '../../../../../shared/factTypes';
import type { KnowledgeBaseItem } from '../../../../../shared/types';
import { Button, FIELD_INPUT_CLASS } from '../../../../ui';
import type { FactFormState } from './factFormState';

interface FactFormProps {
  form: FactFormState;
  documents: KnowledgeBaseItem[];
  saving: boolean;
  onChange: (next: FactFormState) => void;
  onCancel: () => void;
  onSave: () => void;
}

export function FactForm({ form, documents, saving, onChange, onCancel, onSave }: FactFormProps) {
  const set = (patch: Partial<FactFormState>) => onChange({ ...form, ...patch });
  const pickLabel = (label: string) => {
    const known = FACT_KEY_SUGGESTIONS.find(s => s.label === label);
    set(known ? { label, fact_key: known.key, unit: known.unit } : { label, fact_key: '' });
  };
  return (
    <form
      className="grid gap-2 rounded-md border border-line p-3 sm:grid-cols-2"
      onSubmit={e => {
        e.preventDefault();
        onSave();
      }}
    >
      <label className="text-2xs text-ink-muted">
        Fact
        <input
          className={FIELD_INPUT_CLASS}
          list="fact-labels"
          value={form.label}
          required
          onChange={e => pickLabel(e.target.value)}
        />
        <datalist id="fact-labels">
          {FACT_KEY_SUGGESTIONS.map(s => (
            <option key={s.key} value={s.label} />
          ))}
        </datalist>
      </label>
      <label className="text-2xs text-ink-muted">
        Value
        <input
          className={FIELD_INPUT_CLASS}
          value={form.value}
          required
          onChange={e => set({ value: e.target.value })}
        />
      </label>
      <label className="text-2xs text-ink-muted">
        Unit
        <select
          className={FIELD_INPUT_CLASS}
          value={form.unit}
          onChange={e => set({ unit: e.target.value as FactUnit })}
        >
          {FACT_UNITS.map(u => (
            <option key={u} value={u}>
              {u === 'none' ? '(none)' : u}
            </option>
          ))}
        </select>
      </label>
      <label className="text-2xs text-ink-muted">
        Status of the work
        <select
          className={FIELD_INPUT_CLASS}
          value={form.completion}
          onChange={e => set({ completion: e.target.value as FactCompletion })}
        >
          {FACT_COMPLETIONS.map(c => (
            <option key={c} value={c}>
              {FACT_COMPLETION_LABELS[c]}
            </option>
          ))}
        </select>
      </label>
      <label className="text-2xs text-ink-muted">
        Period from
        <input
          type="date"
          className={FIELD_INPUT_CLASS}
          value={form.period_start}
          onChange={e => set({ period_start: e.target.value })}
        />
      </label>
      <label className="text-2xs text-ink-muted">
        Period to
        <input
          type="date"
          className={FIELD_INPUT_CLASS}
          value={form.period_end}
          onChange={e => set({ period_end: e.target.value })}
        />
      </label>
      <label className="text-2xs text-ink-muted">
        Proof file
        <select
          className={FIELD_INPUT_CLASS}
          value={form.proof_item_id}
          onChange={e => set({ proof_item_id: e.target.value })}
        >
          <option value="">No proof yet</option>
          {documents.map(d => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
      </label>
      <label className="text-2xs text-ink-muted">
        Page in that file
        <input
          className={FIELD_INPUT_CLASS}
          value={form.proof_page}
          disabled={!form.proof_item_id}
          onChange={e => set({ proof_page: e.target.value })}
        />
      </label>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? 'Saving…' : 'Save fact'}
        </Button>
      </div>
    </form>
  );
}
