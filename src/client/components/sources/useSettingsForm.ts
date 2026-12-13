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

  const set = (update: (f: T) => T) => setDraft(update(form));

  const submit = async () => {
    const problem = validate?.(form) ?? null;
    if (problem) {
      onMessage(problem);
      return;
    }
    setSaving(true);
    try {
      await save(form);
      onMessage(successMessage);
      await onReload();
      setDraft(null);
    } catch (err) {
      onMessage(errorMessageOf(err, failureMessage));
    } finally {
      setSaving(false);
    }
  };

  return { form, set, dirty, saving, submit };
}
