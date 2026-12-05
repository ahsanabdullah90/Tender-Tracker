import React, { useEffect, useState } from 'react';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { DataSection, Field, StorageSummary, SETTINGS_SECTIONS_CLASS } from './shared';
import { asErrorLike } from '../../../shared/errors.js';
import { KeywordAssistSettings } from './KeywordAssistSettings';
import { ShortlistAiSettings } from './ShortlistAiSettings';

interface AiSettingsPanelProps {
  storage: StorageSummary | null;
  onStorageChange: React.Dispatch<React.SetStateAction<StorageSummary | null>>;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
  /** Reports whether any field differs from what is saved, for the Settings section status. */
  onDirtyChange?: (dirty: boolean) => void;
}

/** Settings panel for Text AI, Vision OCR keys, and daily document ingest budgets. */
export function AiSettingsPanel({
  storage,
  onStorageChange,
  onMessage,
  onReload,
  onDirtyChange
}: AiSettingsPanelProps) {
  const [aiKeyInput, setAiKeyInput] = useState('');
  const [aiSaving, setAiSaving] = useState(false);
  const [textAiKeyInput, setTextAiKeyInput] = useState('');
  const [textAiBaseUrl, setTextAiBaseUrl] = useState('https://api.deepseek.com/v1');
  const [textAiModel, setTextAiModel] = useState('deepseek-chat');
  const [textAiSaving, setTextAiSaving] = useState(false);
  const [budgetsForm, setBudgetsForm] = useState({
    upfrontTimeBudgetSec: 300,
    maxFileMb: 25,
    visionCallsPerScan: 20,
    visionCallsPerDay: 100,
    aiTextCallsPerDay: 150
  });
  const [budgetsSaving, setBudgetsSaving] = useState(false);
  const [textAiDirty, setTextAiDirty] = useState(false);
  const [budgetsDirty, setBudgetsDirty] = useState(false);
  const [keywordDirty, setKeywordDirty] = useState(false);
  const dirty = textAiDirty || budgetsDirty || keywordDirty || aiKeyInput.trim() !== '' || textAiKeyInput.trim() !== '';
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!storage) return;
    if (!textAiDirty) {
      // oxlint-disable-next-line react/set-state-in-effect -- re-seeds the editable form from server data only while it is clean
      if (storage.text_ai_base_url) setTextAiBaseUrl(storage.text_ai_base_url);
      if (storage.text_ai_model) setTextAiModel(storage.text_ai_model);
    }
    if (!budgetsDirty && storage.ingest_budgets) {
      setBudgetsForm({
        upfrontTimeBudgetSec: storage.ingest_budgets.upfrontTimeBudgetSec,
        maxFileMb: storage.ingest_budgets.maxFileMb,
        visionCallsPerScan: storage.ingest_budgets.visionCallsPerScan,
        visionCallsPerDay: storage.ingest_budgets.visionCallsPerDay,
        aiTextCallsPerDay: storage.ingest_budgets.aiTextCallsPerDay ?? 150
      });
    }
  }, [storage, textAiDirty, budgetsDirty]);

  const saveAiKey = async (keyToSave: string) => {
    setAiSaving(true);
    try {
      const data = await apiMutate<{ configured?: boolean; maskedKey?: string | null; message?: string }>(
        '/api/ai/config',
        'POST',
        { apiKey: keyToSave.trim() }
      );
      onStorageChange(prev =>
        prev ? { ...prev, ai_configured: Boolean(data.configured), ai_masked_key: data.maskedKey } : prev
      );
      setAiKeyInput('');
      onMessage(data.message || 'Google AI Studio settings updated.');
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not save API key.');
    } finally {
      setAiSaving(false);
    }
  };

  const saveTextAiConfig = async (opts: { clearKey?: boolean } = {}) => {
    setTextAiSaving(true);
    try {
      const payload: { apiKey?: string | null; baseUrl?: string; model?: string } = opts.clearKey
        ? { apiKey: '' }
        : {
            baseUrl: textAiBaseUrl.trim() || 'https://api.deepseek.com/v1',
            model: textAiModel.trim() || 'deepseek-chat',
            ...(textAiKeyInput.trim() ? { apiKey: textAiKeyInput.trim() } : {})
          };
      const data = await apiMutate<{
        configured?: boolean;
        maskedKey?: string | null;
        baseUrl?: string;
        model?: string;
        message?: string;
      }>('/api/ai/text-config', 'POST', payload);
      onStorageChange(prev =>
        prev
          ? {
              ...prev,
              text_ai_configured: Boolean(data.configured),
              text_ai_masked_key: data.maskedKey,
              text_ai_base_url: data.baseUrl,
              text_ai_model: data.model
            }
          : prev
      );
      setTextAiKeyInput('');
      setTextAiDirty(false);
      onMessage(data.message || 'Text AI Engine settings updated.');
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not save Text AI Engine settings.');
    } finally {
      setTextAiSaving(false);
    }
  };

  return (
    <div className={SETTINGS_SECTIONS_CLASS}>
      <DataSection
        title="Text AI (DeepSeek, Anthropic Claude or OpenAI-compatible)"
        description="Structured text extraction for digital PDFs, DOCX, local OCR cleanup, Paste URL extraction, Firm Vault cards, and Proposal Studio."
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-ink-muted">Status:</span>
            {storage?.text_ai_configured ? (
              <Chip tone="ok">
                Connected ({storage.text_ai_masked_key || 'Active'}) · {storage.text_ai_model || textAiModel}
              </Chip>
            ) : (
              <Chip>Not configured (falls back to Gemini if set)</Chip>
            )}
          </div>
          <Field label="Provider preset">
            <select
              aria-label="Text AI provider preset"
              value={
                textAiBaseUrl.includes('anthropic.com')
                  ? 'anthropic'
                  : textAiBaseUrl.includes('groq.com')
                    ? 'groq'
                    : textAiBaseUrl.includes('cerebras.ai')
                      ? 'cerebras'
                      : textAiBaseUrl.includes('deepseek.com')
                        ? 'deepseek'
                        : 'custom'
              }
              onChange={e => {
                const preset = e.target.value;
                setTextAiDirty(true);
                if (preset === 'anthropic') {
                  setTextAiBaseUrl('https://api.anthropic.com/v1');
                  setTextAiModel('claude-sonnet-4-20250514');
                } else if (preset === 'groq') {
                  setTextAiBaseUrl('https://api.groq.com/openai/v1');
                  setTextAiModel('llama-3.3-70b-versatile');
                } else if (preset === 'cerebras') {
                  setTextAiBaseUrl('https://api.cerebras.ai/v1');
                  setTextAiModel('llama-3.3-70b');
                } else if (preset === 'deepseek') {
                  setTextAiBaseUrl('https://api.deepseek.com/v1');
                  setTextAiModel('deepseek-chat');
                } else if (
                  preset === 'custom' &&
                  (textAiBaseUrl.includes('anthropic.com') ||
                    textAiBaseUrl.includes('deepseek.com') ||
                    textAiBaseUrl.includes('groq.com') ||
                    textAiBaseUrl.includes('cerebras.ai'))
                ) {
                  setTextAiBaseUrl('https://openrouter.ai/api/v1');
                  setTextAiModel('meta-llama/llama-3.3-70b-instruct:free');
                }
              }}
              className={FIELD_INPUT_CLASS}
            >
              <option value="deepseek">DeepSeek (deepseek-chat)</option>
              <option value="groq">Groq Free Tier (llama-3.3-70b-versatile)</option>
              <option value="cerebras">Cerebras Free Tier (llama-3.3-70b)</option>
              <option value="anthropic">Anthropic Claude (claude-sonnet-4-20250514)</option>
              <option value="custom">OpenRouter or custom OpenAI-compatible</option>
            </select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Base URL">
              <input
                type="url"
                value={textAiBaseUrl}
                onChange={e => {
                  setTextAiDirty(true);
                  setTextAiBaseUrl(e.target.value);
                }}
                placeholder="https://api.deepseek.com/v1"
                className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
              />
            </Field>
            <Field label="Model">
              <input
                value={textAiModel}
                onChange={e => {
                  setTextAiDirty(true);
                  setTextAiModel(e.target.value);
                }}
                placeholder="deepseek-chat"
                className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[260px] flex-1">
              <Field label="Text AI API key">
                <input
                  type="password"
                  autoComplete="off"
                  value={textAiKeyInput}
                  onChange={e => setTextAiKeyInput(e.target.value)}
                  placeholder={
                    storage?.text_ai_configured
                      ? 'Enter a new key to replace current key…'
                      : 'Paste API key (sk-… or sk-ant-…)'
                  }
                  className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
                />
              </Field>
            </div>
            <Button
              variant="primary"
              disabled={textAiSaving || (!textAiKeyInput.trim() && !storage?.text_ai_configured)}
              onClick={() => void saveTextAiConfig()}
            >
              {textAiSaving ? 'Saving…' : 'Save text AI'}
            </Button>
            {storage?.text_ai_configured && (
              <Button disabled={textAiSaving} onClick={() => void saveTextAiConfig({ clearKey: true })}>
                Remove key
              </Button>
            )}
          </div>
        </div>
      </DataSection>

      <DataSection
        title="Google Gemini (scanned documents and keyword suggestions)"
        description="Reads scanned NITs, newspaper clippings, and image attachments when no digital text layer exists, and suggests words in the Keywords tab."
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-ink-muted">Status:</span>
            {storage?.ai_configured ? (
              <Chip tone="ok">
                Connected ({storage.ai_masked_key || 'Active'}) · Gemini Flash (Multi-Model Failover)
              </Chip>
            ) : (
              <Chip>Not configured</Chip>
            )}
          </div>
          <div data-testid="claude-vision-status" className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-ink-muted">Claude Vision fallback:</span>
            {storage?.claude_vision?.configured ? (
              storage.claude_vision.available ? (
                <Chip tone="ok">
                  {storage.ai_configured
                    ? 'Active: reads scans when Gemini is cooling down'
                    : 'Active: reads scans in place of Gemini'}
                </Chip>
              ) : (
                <Chip tone="warn">Cooling down after a rate limit or server error</Chip>
              )
            ) : (
              <Chip>Off (set Text AI to Anthropic Claude to enable)</Chip>
            )}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[260px] flex-1">
              <Field label="Gemini API key">
                <input
                  type="password"
                  autoComplete="off"
                  value={aiKeyInput}
                  onChange={e => setAiKeyInput(e.target.value)}
                  placeholder={
                    storage?.ai_configured
                      ? 'Enter a new key to replace current key…'
                      : 'Paste AIzaSy… key from aistudio.google.com'
                  }
                  className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
                />
              </Field>
            </div>
            <Button
              variant="primary"
              disabled={aiSaving || !aiKeyInput.trim()}
              onClick={() => void saveAiKey(aiKeyInput)}
            >
              {aiSaving ? 'Saving…' : 'Save API key'}
            </Button>
            {storage?.ai_configured && (
              <Button disabled={aiSaving} onClick={() => void saveAiKey('')}>
                Remove key
              </Button>
            )}
          </div>
          <KeywordAssistSettings
            budgets={storage?.ingest_budgets}
            geminiConfigured={Boolean(storage?.ai_configured)}
            onMessage={onMessage}
            onReload={onReload}
            onDirtyChange={setKeywordDirty}
          />
        </div>
      </DataSection>

      <DataSection
        title="Document download and vision budgets"
        description="Controls how long scans spend fetching documents upfront, maximum file size, and Gemini Vision OCR caps per scan and per day."
      >
        <div className="space-y-3">
          {storage?.ingest_budgets && (
            <div className="flex flex-wrap gap-4 text-xs text-ink-muted">
              <div>
                Daily Vision usage today:{' '}
                <span className="font-mono font-semibold text-ink">
                  {storage.ingest_budgets.dailyVisionUsed} / {storage.ingest_budgets.visionCallsPerDay}
                </span>{' '}
                calls
              </div>
              <div>
                Daily AI-text usage today:{' '}
                <span className="font-mono font-semibold text-ink">
                  {storage.ingest_budgets.dailyAiTextUsed ?? 0} / {storage.ingest_budgets.aiTextCallsPerDay ?? 150}
                </span>{' '}
                calls
              </div>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="Upfront scan budget (sec)">
              <input
                type="number"
                min={0}
                max={3600}
                value={budgetsForm.upfrontTimeBudgetSec}
                onChange={e => {
                  setBudgetsDirty(true);
                  setBudgetsForm(f => ({ ...f, upfrontTimeBudgetSec: Number(e.target.value) }));
                }}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <Field label="Max file size (MB)">
              <input
                type="number"
                min={1}
                max={200}
                value={budgetsForm.maxFileMb}
                onChange={e => {
                  setBudgetsDirty(true);
                  setBudgetsForm(f => ({ ...f, maxFileMb: Number(e.target.value) }));
                }}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <Field label="Vision calls per scan">
              <input
                type="number"
                min={0}
                max={500}
                value={budgetsForm.visionCallsPerScan}
                onChange={e => {
                  setBudgetsDirty(true);
                  setBudgetsForm(f => ({ ...f, visionCallsPerScan: Number(e.target.value) }));
                }}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <Field label="Vision calls per day">
              <input
                type="number"
                min={0}
                max={5000}
                value={budgetsForm.visionCallsPerDay}
                onChange={e => {
                  setBudgetsDirty(true);
                  setBudgetsForm(f => ({ ...f, visionCallsPerDay: Number(e.target.value) }));
                }}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <Field label="AI-text calls per day">
              <input
                type="number"
                min={0}
                max={5000}
                value={budgetsForm.aiTextCallsPerDay}
                onChange={e => {
                  setBudgetsDirty(true);
                  setBudgetsForm(f => ({ ...f, aiTextCallsPerDay: Number(e.target.value) }));
                }}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
          </div>
          <Button
            variant="primary"
            disabled={budgetsSaving}
            onClick={async () => {
              const vals = [
                { n: budgetsForm.upfrontTimeBudgetSec, min: 0, max: 3600, label: 'Upfront scan budget' },
                { n: budgetsForm.maxFileMb, min: 1, max: 200, label: 'Max file size' },
                { n: budgetsForm.visionCallsPerScan, min: 0, max: 500, label: 'Vision calls per scan' },
                { n: budgetsForm.visionCallsPerDay, min: 0, max: 5000, label: 'Vision calls per day' },
                { n: budgetsForm.aiTextCallsPerDay, min: 0, max: 5000, label: 'AI-text calls per day' }
              ];
              const bad = vals.find(v => !Number.isFinite(v.n) || v.n < v.min || v.n > v.max);
              if (bad) {
                onMessage(`${bad.label} must be between ${bad.min} and ${bad.max}.`);
                return;
              }
              setBudgetsSaving(true);
              try {
                await apiMutate('/api/system/ingest-budgets', 'POST', budgetsForm);
                setBudgetsDirty(false);
                onMessage('Document ingest budgets saved.');
                void onReload();
              } catch (errCaught) {
                const err = asErrorLike(errCaught);
                onMessage(err?.message || 'Could not save ingest budgets.');
              } finally {
                setBudgetsSaving(false);
              }
            }}
          >
            {budgetsSaving ? 'Saving…' : 'Save ingest budgets'}
          </Button>
        </div>
      </DataSection>

      <ShortlistAiSettings storage={storage} onMessage={onMessage} onReload={onReload} />
    </div>
  );
}
