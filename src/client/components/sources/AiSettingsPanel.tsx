import React, { useEffect, useState } from 'react';
import {
  CLAUDE_DEFAULT_MODEL,
  DEFAULT_OPENCODE_GO_BASE_URL,
  DEEPSEEK_V4_DEFAULT_MODEL,
  DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS,
  type AiToolId,
  type AiToolRouteConfig,
  type AiToolRoutingMap
} from '../../../shared/aiTools';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { DataSection, Field, StorageSummary, SETTINGS_SECTIONS_CLASS } from './shared';
import { asErrorLike } from '../../../shared/errors.js';
import { KeywordAssistSettings } from './KeywordAssistSettings';
import { ToolModelRoutingPanel } from './ToolModelRoutingPanel';
import { IngestBudgetsSection } from './IngestBudgetsSection';
import { AiProcessingWindowsSection } from './AiProcessingWindowsSection';
import { AiUsageSection } from './AiUsageSection';
import { ClaudeSettingsSection } from './ClaudeSettingsSection';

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
  const [textAiModel, setTextAiModel] = useState(DEEPSEEK_V4_DEFAULT_MODEL);
  const [textAiFallbackModel, setTextAiFallbackModel] = useState('');
  const [toolModels, setToolModels] = useState<AiToolRoutingMap>({});
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [textAiSaving, setTextAiSaving] = useState(false);
  const [textAiDirty, setTextAiDirty] = useState(false);
  const [budgetsDirty, setBudgetsDirty] = useState(false);
  const [windowsDirty, setWindowsDirty] = useState(false);
  const [usageDirty, setUsageDirty] = useState(false);
  const [keywordDirty, setKeywordDirty] = useState(false);
  const [claudeDirty, setClaudeDirty] = useState(false);
  const dirty =
    textAiDirty ||
    claudeDirty ||
    budgetsDirty ||
    windowsDirty ||
    usageDirty ||
    keywordDirty ||
    aiKeyInput.trim() !== '' ||
    textAiKeyInput.trim() !== '';
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!storage) return;
    if (!textAiDirty) {
      // oxlint-disable-next-line react/set-state-in-effect -- re-seeds the editable form from server data only while it is clean
      if (storage.text_ai_base_url) setTextAiBaseUrl(storage.text_ai_base_url);
      if (storage.text_ai_model) setTextAiModel(storage.text_ai_model);
      setTextAiFallbackModel(storage.text_ai_fallback_model ?? '');
      setToolModels(storage.text_ai_tool_models ?? {});
    }
  }, [storage, textAiDirty]);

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

  const saveTextAiConfig = async (
    opts: {
      clearKey?: boolean;
      overrideModel?: string;
      overrideFallbackModel?: string;
      overrideToolModels?: AiToolRoutingMap;
    } = {}
  ) => {
    setTextAiSaving(true);
    try {
      const nextModel = (opts.overrideModel ?? textAiModel).trim() || DEEPSEEK_V4_DEFAULT_MODEL;
      const nextToolModels = opts.overrideToolModels ?? toolModels;
      const hasPrevFallback = Boolean(storage?.text_ai_fallback_model);
      const hasPrevTools = Boolean(storage?.text_ai_tool_models && Object.keys(storage.text_ai_tool_models).length > 0);
      const trimmedFallback = (opts.overrideFallbackModel ?? textAiFallbackModel).trim();
      const payload: {
        apiKey?: string | null;
        baseUrl?: string;
        model?: string;
        fallbackModel?: string | null;
        toolModels?: AiToolRoutingMap;
      } = opts.clearKey
        ? { apiKey: '' }
        : {
            baseUrl: textAiBaseUrl.trim() || 'https://api.deepseek.com/v1',
            model: nextModel,
            ...(trimmedFallback || hasPrevFallback ? { fallbackModel: trimmedFallback || null } : {}),
            ...(Object.keys(nextToolModels).length > 0 || hasPrevTools ? { toolModels: nextToolModels } : {}),
            ...(textAiKeyInput.trim() ? { apiKey: textAiKeyInput.trim() } : {})
          };
      const data = await apiMutate<{
        configured?: boolean;
        maskedKey?: string | null;
        baseUrl?: string;
        model?: string;
        fallbackModel?: string | null;
        toolModels?: AiToolRoutingMap;
        message?: string;
      }>('/api/ai/text-config', 'POST', payload);
      onStorageChange(prev =>
        prev
          ? {
              ...prev,
              text_ai_configured: Boolean(data.configured),
              text_ai_masked_key: data.maskedKey,
              text_ai_base_url: data.baseUrl,
              text_ai_model: data.model,
              text_ai_fallback_model: data.fallbackModel ?? null,
              text_ai_tool_models: data.toolModels ?? {}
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

  const fetchGatewayModels = async () => {
    setFetchingModels(true);
    try {
      const data = await apiMutate<{ models?: string[] }>('/api/ai/models', 'POST', {
        baseUrl: textAiBaseUrl.trim() || undefined
      });
      const list = Array.isArray(data.models) ? data.models : [];
      setFetchedModels(list);
      onMessage(
        list.length > 0 ? `Loaded ${list.length} model(s) from provider.` : 'Provider returned an empty model list.'
      );
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not fetch models from provider.');
    } finally {
      setFetchingModels(false);
    }
  };

  const updateToolRoute = (toolId: AiToolId, patch: Partial<AiToolRouteConfig>) => {
    setTextAiDirty(true);
    setToolModels(prev => {
      const merged: AiToolRouteConfig = { ...prev[toolId], ...patch };
      const cleaned: AiToolRouteConfig = {};
      if (merged.enabled === false) cleaned.enabled = false;
      if (merged.model?.trim()) cleaned.model = merged.model;
      if (merged.fallbackModel?.trim()) cleaned.fallbackModel = merged.fallbackModel;
      if (merged.provider && merged.provider !== 'auto') cleaned.provider = merged.provider;
      if (merged.protocol && merged.protocol !== 'auto') cleaned.protocol = merged.protocol;
      const next = { ...prev };
      if (Object.keys(cleaned).length > 0) next[toolId] = cleaned;
      else delete next[toolId];
      return next;
    });
  };

  const applyDeepSeekSplit = (enableOffPeak = false) => {
    setTextAiBaseUrl('https://api.deepseek.com/v1');
    setTextAiModel(DEEPSEEK_V4_DEFAULT_MODEL);
    setTextAiFallbackModel(DEEPSEEK_V4_DEFAULT_MODEL);
    setToolModels(DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS);
    if (storage?.text_ai_configured) {
      void saveTextAiConfig({
        overrideModel: DEEPSEEK_V4_DEFAULT_MODEL,
        overrideFallbackModel: DEEPSEEK_V4_DEFAULT_MODEL,
        overrideToolModels: DEEPSEEK_V4_RECOMMENDED_TOOL_MODELS
      });
    } else {
      setTextAiDirty(true);
    }
    if (enableOffPeak) {
      void apiMutate('/api/system/ingest-budgets', 'POST', { processingWindowMode: 'deepseek_offpeak' })
        .then(() => onReload())
        .catch(() => {});
    }
  };

  return (
    <div className={SETTINGS_SECTIONS_CLASS}>
      <DataSection
        title="Text AI engine (DeepSeek, OpenCode Go, OpenRouter)"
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
                  : textAiBaseUrl.includes('opencode.ai')
                    ? 'opencode_go'
                    : textAiBaseUrl.includes('deepseek.com')
                      ? 'deepseek'
                      : 'custom'
              }
              onChange={e => {
                const preset = e.target.value;
                setTextAiDirty(true);
                if (preset === 'anthropic') {
                  setTextAiBaseUrl('https://api.anthropic.com/v1');
                  setTextAiModel(CLAUDE_DEFAULT_MODEL);
                } else if (preset === 'opencode_go') {
                  setTextAiBaseUrl(DEFAULT_OPENCODE_GO_BASE_URL);
                  setTextAiModel('deepseek-v4.1-flash');
                } else if (preset === 'deepseek') {
                  setTextAiBaseUrl('https://api.deepseek.com/v1');
                  setTextAiModel(DEEPSEEK_V4_DEFAULT_MODEL);
                } else if (
                  preset === 'custom' &&
                  (textAiBaseUrl.includes('anthropic.com') ||
                    textAiBaseUrl.includes('deepseek.com') ||
                    textAiBaseUrl.includes('opencode.ai'))
                ) {
                  setTextAiBaseUrl('https://openrouter.ai/api/v1');
                  setTextAiModel('anthropic/claude-sonnet-4');
                }
              }}
              className={FIELD_INPUT_CLASS}
            >
              <option value="deepseek">DeepSeek V4 (deepseek-flash)</option>
              <option value="opencode_go">OpenCode Go (opencode.ai/zen/go/v1)</option>
              <option value="anthropic">Anthropic Claude ({CLAUDE_DEFAULT_MODEL})</option>
              <option value="custom">OpenRouter or custom OpenAI-compatible</option>
            </select>
          </Field>
          {textAiBaseUrl.includes('deepseek.com') && textAiModel === 'deepseek-chat' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2 p-2.5 text-xs">
              <span>
                You are using the legacy <code className="font-mono">deepseek-chat</code> alias. Upgrade to DeepSeek V4
                (<code className="font-mono">deepseek-flash</code> + <code className="font-mono">deepseek-v4-pro</code>)
                for Vision OCR, keyword suggestions, and smarter proposals.
              </span>
              <Button onClick={() => applyDeepSeekSplit(true)}>Switch to DeepSeek V4 split</Button>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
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
            <Field label="Default model">
              <input
                list="text-ai-model-options"
                value={textAiModel}
                onChange={e => {
                  setTextAiDirty(true);
                  setTextAiModel(e.target.value);
                }}
                placeholder={DEEPSEEK_V4_DEFAULT_MODEL}
                className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
              />
            </Field>
            <Field label="Fallback model (optional)">
              <input
                list="text-ai-model-options"
                value={textAiFallbackModel}
                onChange={e => {
                  setTextAiDirty(true);
                  setTextAiFallbackModel(e.target.value);
                }}
                placeholder="e.g. deepseek-flash"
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
            <Button disabled={fetchingModels || !storage?.text_ai_configured} onClick={() => void fetchGatewayModels()}>
              {fetchingModels ? 'Fetching…' : 'Fetch models'}
            </Button>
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

      <ClaudeSettingsSection
        storage={storage}
        onStorageChange={onStorageChange}
        onMessage={onMessage}
        onDirtyChange={setClaudeDirty}
      />

      <ToolModelRoutingPanel
        baseUrl={textAiBaseUrl}
        defaultModel={textAiModel}
        toolModels={toolModels}
        fetchedModels={fetchedModels}
        textAiConfigured={Boolean(storage?.text_ai_configured)}
        claudeConfigured={Boolean(storage?.anthropic_configured)}
        claudeModel={storage?.anthropic_model || CLAUDE_DEFAULT_MODEL}
        saving={textAiSaving}
        dirty={textAiDirty}
        onChangeToolRoute={updateToolRoute}
        onApplyDeepSeekSplit={() => applyDeepSeekSplit(false)}
        onApplyDeepSeekWithOffPeak={() => applyDeepSeekSplit(true)}
        onResetAll={() => {
          setTextAiDirty(true);
          setToolModels({});
        }}
        onSave={() => saveTextAiConfig()}
      />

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
              <Chip>Off (add a key in the Anthropic Claude card to enable)</Chip>
            )}
          </div>
          <div data-testid="openai-vision-status" className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-ink-muted">Text AI Vision OCR:</span>
            {storage?.openai_vision?.configured ? (
              storage.openai_vision.available ? (
                <Chip tone="ok">Active ({storage.openai_vision.model || DEEPSEEK_V4_DEFAULT_MODEL})</Chip>
              ) : (
                <Chip tone="warn">Cooling down after a rate limit or server error</Chip>
              )
            ) : (
              <Chip>Off (assign a vision model like deepseek-flash above to enable)</Chip>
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
            textAiConfigured={Boolean(storage?.text_ai_configured)}
            onMessage={onMessage}
            onReload={onReload}
            onDirtyChange={setKeywordDirty}
          />
        </div>
      </DataSection>

      <IngestBudgetsSection
        budgets={storage?.ingest_budgets}
        onMessage={onMessage}
        onReload={onReload}
        onDirtyChange={setBudgetsDirty}
      />

      <AiProcessingWindowsSection
        budgets={storage?.ingest_budgets}
        onMessage={onMessage}
        onReload={onReload}
        onDirtyChange={setWindowsDirty}
      />

      <AiUsageSection
        usage={storage?.ai_usage}
        budgets={storage?.ingest_budgets}
        onMessage={onMessage}
        onReload={onReload}
        onDirtyChange={setUsageDirty}
      />
    </div>
  );
}
