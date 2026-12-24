/** The add and edit form of the fact register. */
import {
  FACT_COMPLETIONS,
  FACT_COMPLETION_LABELS,
  FACT_TYPES,
  factByStatus,
  factType,
  type FactCompletion,
  type FactKey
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
  const type = factType(form.fact_key) ?? FACT_TYPES[0];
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
        <select
          className={FIELD_INPUT_CLASS}
          value={form.fact_key}
          onChange={e => {
            const fact_key = e.target.value as FactKey;
            set({ fact_key, value: '', completion: factByStatus(fact_key) ? 'completed' : 'not_applicable' });
          }}
        >
          {FACT_TYPES.map(t => (
            <option key={t.key} value={t.key}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <label className="text-2xs text-ink-muted">
        Value{type.unit !== 'none' ? ` (${type.unit})` : ''}
        <input
          type={type.input === 'date' ? 'date' : 'text'}
          inputMode={type.input === 'number' ? 'decimal' : undefined}
          className={FIELD_INPUT_CLASS}
          value={form.value}
          required
          onChange={e => set({ value: e.target.value })}
        />
      </label>
      {type.kind === 'yearly' && (
        <>
          <label className="text-2xs text-ink-muted">
            Year it is for
            <input
              type="number"
              min={1900}
              max={2200}
              className={FIELD_INPUT_CLASS}
              value={form.period_year}
              required
              onChange={e => set({ period_year: e.target.value })}
            />
          </label>
          <label className="text-2xs text-ink-muted">
            Period starts (optional)
            <input
              type="date"
              className={FIELD_INPUT_CLASS}
              value={form.period_start}
              onChange={e => set({ period_start: e.target.value })}
            />
          </label>
          {factByStatus(form.fact_key) && (
            <label className="text-2xs text-ink-muted">
              Status of the work
              <select
                className={FIELD_INPUT_CLASS}
                value={form.completion}
                onChange={e => set({ completion: e.target.value as FactCompletion })}
              >
                {FACT_COMPLETIONS.filter(c => c !== 'not_applicable').map(c => (
                  <option key={c} value={c}>
                    {FACT_COMPLETION_LABELS[c]}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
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
