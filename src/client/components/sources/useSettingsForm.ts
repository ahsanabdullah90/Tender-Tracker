import { useEffect, useState } from 'react';
import { errorMessageOf } from '../../ui';

/**
 * The draft / dirty / save cycle every Settings section repeats (CL-8). `saved` is the stored value;
 * editing creates a draft, `dirty` compares field by field, and `submit` validates, saves, reports
 * through `onMessage`, reloads and drops the draft. Server validation errors come back as the message.
 */
export function useSettingsForm<T extends Record<string, unknown>>({
  saved,
  enabled = true,
  validate,
  save,
  successMessage,
  failureMessage,
  onMessage,
  onReload,
  onDirtyChange
}: {
  saved: T;
  /** False while the saved values have not loaded; the form is then never dirty. */
  enabled?: boolean;
  /** Returns an error message to show instead of saving, or null when the form is valid. */
  validate?: (form: T) => string | null;
  save: (form: T) => Promise<unknown>;
  successMessage: string;
  failureMessage: string;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  // `null` shows the saved values; an object is an unsaved edit.
  const [draft, setDraft] = useState<T | null>(null);
  const [saving, setSaving] = useState(false);
  const form = draft ?? saved;
  const dirty = enabled && draft !== null && (Object.keys(saved) as (keyof T)[]).some(key => draft[key] !== saved[key]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  /** Inputs lock while saving or before the saved values have loaded, so defaults are never saved over stored values. */
  const disabled = saving || !enabled;

  const set = (update: (f: T) => T) => setDraft(d => update(d ?? saved));

  const submit = async () => {
    if (disabled) return;
    const submitted = form;
    const problem = validate?.(form) ?? null;
    if (problem) {
      onMessage(problem);
      return;
    }
    setSaving(true);
    try {
      await save(submitted);
      onMessage(successMessage);
      await onReload();
      // Keep any edit made while saving; clear the draft only when it still equals what was saved.
      setDraft(d => (d && (Object.keys(submitted) as (keyof T)[]).every(key => d[key] === submitted[key]) ? null : d));
    } catch (err) {
      onMessage(errorMessageOf(err, failureMessage));
    } finally {
      setSaving(false);
    }
  };

  return { form, set, dirty, saving, disabled, submit };
}
