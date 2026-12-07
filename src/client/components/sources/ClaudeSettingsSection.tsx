import React, { useEffect, useState } from 'react';
import { CLAUDE_DEFAULT_MODEL, CLAUDE_MODEL_SUGGESTIONS } from '../../../shared/aiTools';
import { asErrorLike } from '../../../shared/errors.js';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { DataSection, Field, StorageSummary } from './shared';

interface ClaudeSettingsSectionProps {
  storage: StorageSummary | null;
  onStorageChange: React.Dispatch<React.SetStateAction<StorageSummary | null>>;
  onMessage: (msg: string) => void;
  /** Refreshes storage so the Vision OCR status picks up the new key. */
  onReload?: () => Promise<void>;
  /** Reports whether the key or model field differs from what is saved. */
  onDirtyChange?: (dirty: boolean) => void;
}

interface AnthropicConfigResponse {
  configured?: boolean;
  maskedKey?: string | null;
  model?: string;
  keySource?: StorageSummary['anthropic_key_source'];
  message?: string;
}

/** "Claude Vision fallback" status line for the scanned-documents card, saying why it is off when it is. */
export function ClaudeVisionStatus({ storage }: { storage: StorageSummary | null }) {
  const vision = storage?.claude_vision;
  return (
    <div data-testid="claude-vision-status" className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-ink-muted">Claude Vision fallback:</span>
      {vision?.configured ? (
        vision.available ? (
          <Chip tone="ok">
            {storage?.ai_configured
              ? 'Active: reads scans when Gemini is cooling down'
              : 'Active: reads scans in place of Gemini'}
          </Chip>
        ) : (
          <Chip tone="warn">Cooling down after a rate limit or server error</Chip>
        )
      ) : storage?.anthropic_configured ? (
        <Chip>Off (set Engine for Scanned Document Vision OCR to Auto or Anthropic Claude)</Chip>
      ) : (
        <Chip>Off (add a key in the Anthropic Claude card to enable)</Chip>
      )}
    </div>
  );
}

/** Datalist id shared with the per-feature model inputs when a feature runs on Claude. */
export const CLAUDE_MODEL_DATALIST_ID = 'claude-model-options';

/** "Anthropic Claude" card: its own API key and model, used alongside the Text AI engine and Gemini. */
export function ClaudeSettingsSection({
  storage,
  onStorageChange,
  onMessage,
  onReload,
  onDirtyChange
}: ClaudeSettingsSectionProps) {
  const savedModel = storage?.anthropic_model || CLAUDE_DEFAULT_MODEL;
  const [keyInput, setKeyInput] = useState('');
  // `null` shows the saved model; a string is an unsaved edit.
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const model = modelDraft ?? savedModel;
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const configured = Boolean(storage?.anthropic_configured);
  const keySource = storage?.anthropic_key_source ?? null;
  const dirty = keyInput.trim() !== '' || model.trim() !== savedModel;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const save = async (opts: { removeKey?: boolean } = {}) => {
    setSaving(true);
    try {
      const body = opts.removeKey
        ? { apiKey: '' }
        : { model: model.trim(), ...(keyInput.trim() ? { apiKey: keyInput.trim() } : {}) };
      const data = await apiMutate<AnthropicConfigResponse>('/api/ai/anthropic-config', 'POST', body);
      onStorageChange(prev =>
        prev
          ? {
              ...prev,
              anthropic_configured: Boolean(data.configured),
              anthropic_masked_key: data.maskedKey ?? null,
              anthropic_model: data.model,
              anthropic_key_source: data.keySource ?? null
            }
          : prev
      );
      setKeyInput('');
      setModelDraft(null);
      setTestResult(null);
      onMessage(data.message || 'Anthropic Claude settings updated.');
      void onReload?.().catch(() => {});
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not save Anthropic Claude settings.');
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    try {
      const res = await apiMutate<{ ok?: boolean; message?: string }>('/api/ai/test', 'POST', {
        provider: 'claude',
        model: model.trim() || undefined,
        mode: 'text'
      });
      setTestResult({ ok: Boolean(res.ok), message: res.message || (res.ok ? 'OK' : 'Test failed') });
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setTestResult({ ok: false, message: err?.message || 'Test request failed' });
    } finally {
      setTesting(false);
    }
  };

  const sourceNote =
    keySource === 'text_ai'
      ? ' · using the Text AI engine key'
      : keySource === 'env'
        ? ' · from ANTHROPIC_API_KEY'
        : '';

  return (
    <DataSection
      title="Anthropic Claude"
      description="Claude's own API key, used alongside DeepSeek and Gemini. Pick Claude for a feature in the Engine column of “Which AI each feature uses” below. With a key saved, Claude also reads scanned tender notices when Gemini is unavailable (while Scanned Document Vision OCR is on Auto)."
    >
      <datalist id={CLAUDE_MODEL_DATALIST_ID}>
        {CLAUDE_MODEL_SUGGESTIONS.map(id => (
          <option key={id} value={id} />
        ))}
      </datalist>
      <div className="space-y-3">
        <div data-testid="claude-key-status" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-ink-muted">Status:</span>
          {configured ? (
            <Chip tone="ok">
              Connected ({storage?.anthropic_masked_key || 'Active'}) · {savedModel}
              {sourceNote}
            </Chip>
          ) : (
            <Chip>Not configured</Chip>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[260px] flex-1">
            <Field label="Claude API key">
              <input
                type="password"
                autoComplete="off"
                value={keyInput}
                onChange={e => setKeyInput(e.target.value)}
                placeholder={keySource === 'own' ? 'Enter a new key to replace current key…' : 'Paste sk-ant-… key'}
                className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
              />
            </Field>
          </div>
          <div className="w-56">
            <Field label="Claude model">
              <input
                list={CLAUDE_MODEL_DATALIST_ID}
                value={model}
                onChange={e => setModelDraft(e.target.value)}
                placeholder={CLAUDE_DEFAULT_MODEL}
                className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
              />
            </Field>
          </div>
          <Button
            variant="primary"
            disabled={saving || !dirty || (!keyInput.trim() && !configured)}
            onClick={() => void save()}
          >
            {saving ? 'Saving…' : 'Save Claude'}
          </Button>
          <Button disabled={testing || !configured} onClick={() => void runTest()}>
            {testing ? 'Testing…' : 'Test'}
          </Button>
          {keySource === 'own' && (
            <Button disabled={saving} onClick={() => void save({ removeKey: true })}>
              Remove key
            </Button>
          )}
        </div>
        <p className="text-xs text-ink-muted">
          {CLAUDE_MODEL_SUGGESTIONS[1]} is the cheapest; {CLAUDE_MODEL_SUGGESTIONS[2]} is the strongest.
        </p>
        {testResult && (
          <div className={`text-xs ${testResult.ok ? 'text-ok' : 'text-danger'}`}>{testResult.message}</div>
        )}
      </div>
    </DataSection>
  );
}
