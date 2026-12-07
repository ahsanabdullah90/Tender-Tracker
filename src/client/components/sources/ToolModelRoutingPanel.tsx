import { useState } from 'react';
import {
  AI_TOOL_DEFINITIONS,
  DEEPSEEK_V4_DEFAULT_MODEL,
  DEEPSEEK_V4_PRO_MODEL,
  type AiToolId,
  type AiToolProtocolMode,
  type AiToolProviderMode,
  type AiToolRouteConfig,
  type AiToolRoutingMap
} from '../../../shared/aiTools';
import { asErrorLike } from '../../../shared/errors.js';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { DataSection, Field } from './shared';

interface ToolModelRoutingPanelProps {
  baseUrl: string;
  defaultModel: string;
  toolModels: AiToolRoutingMap;
  fetchedModels: string[];
  textAiConfigured: boolean;
  saving: boolean;
  dirty: boolean;
  onChangeToolRoute: (toolId: AiToolId, patch: Partial<AiToolRouteConfig>) => void;
  onApplyDeepSeekSplit: () => void;
  onApplyDeepSeekWithOffPeak?: () => void;
  onResetAll: () => void;
  onSave: () => Promise<void>;
}

interface TestOutcome {
  ok: boolean;
  message: string;
}

export function ToolModelRoutingPanel({
  baseUrl,
  defaultModel,
  toolModels,
  fetchedModels,
  textAiConfigured,
  saving,
  dirty,
  onChangeToolRoute,
  onApplyDeepSeekSplit,
  onApplyDeepSeekWithOffPeak,
  onResetAll,
  onSave
}: ToolModelRoutingPanelProps) {
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [testingTool, setTestingTool] = useState<AiToolId | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<AiToolId, TestOutcome>>>({});

  const suggestions = Array.from(
    new Set([...fetchedModels, DEEPSEEK_V4_DEFAULT_MODEL, DEEPSEEK_V4_PRO_MODEL, defaultModel.trim()].filter(Boolean))
  );

  const toggleAdvanced = (toolId: AiToolId) => {
    setExpandedTools(prev => ({ ...prev, [toolId]: !prev[toolId] }));
  };

  const runToolTest = async (toolId: AiToolId, isVision?: boolean) => {
    const route = toolModels[toolId];
    const targetModel = route?.model?.trim() || defaultModel.trim();
    setTestingTool(toolId);
    try {
      const res = await apiMutate<{ ok?: boolean; message?: string }>('/api/ai/test', 'POST', {
        model: targetModel || undefined,
        baseUrl: baseUrl.trim() || undefined,
        protocol: route?.protocol ?? 'auto',
        mode: isVision ? 'vision' : 'text'
      });
      setTestResults(prev => ({
        ...prev,
        [toolId]: { ok: Boolean(res.ok), message: res.message || (res.ok ? 'OK' : 'Test failed') }
      }));
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setTestResults(prev => ({
        ...prev,
        [toolId]: { ok: false, message: err?.message || 'Test request failed' }
      }));
    } finally {
      setTestingTool(null);
    }
  };

  return (
    <DataSection
      title="Per-feature AI toggles & model assignment"
      description="Turn individual AI features on or off and assign a specialized model to each tool (e.g. deepseek-v4-pro for Proposal Studio & Gap Analysis, deepseek-flash for Auto-Brief, Vault OCR, keywords, and Vision OCR). Blank inherits your default model."
    >
      <datalist id="text-ai-model-options">
        {suggestions.map(id => (
          <option key={id} value={id} />
        ))}
      </datalist>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <Button onClick={onApplyDeepSeekSplit}>Apply DeepSeek V4 split</Button>
            {onApplyDeepSeekWithOffPeak && (
              <Button onClick={onApplyDeepSeekWithOffPeak}>Apply DeepSeek V4 + 50% off-peak</Button>
            )}
            <Button onClick={onResetAll}>Reset all to default</Button>
          </div>
          <Button variant="primary" disabled={saving || !dirty} onClick={() => void onSave()}>
            {saving ? 'Saving…' : 'Save tool routing'}
          </Button>
        </div>

        <div className="divide-y divide-line rounded-lg border border-line bg-surface">
          {AI_TOOL_DEFINITIONS.map(tool => {
            const route = toolModels[tool.id] ?? {};
            const isEnabled = route.enabled !== false;
            const isOpen = Boolean(expandedTools[tool.id]);
            const outcome = testResults[tool.id];
            const isTesting = testingTool === tool.id;
            return (
              <div
                key={tool.id}
                data-testid={`tool-route-${tool.id}`}
                className={`space-y-2 p-3 ${isEnabled ? '' : 'opacity-70'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-ink">
                        <input
                          type="checkbox"
                          checked={isEnabled}
                          aria-label={`Enable ${tool.label}`}
                          onChange={e => onChangeToolRoute(tool.id, { enabled: e.target.checked })}
                        />
                        <span>{isEnabled ? 'On' : 'Off'}</span>
                      </label>
                      <span className="text-sm font-semibold text-ink">{tool.label}</span>
                      <Chip tone={tool.privacyClass === 'firm_private' ? 'warn' : 'neutral'}>
                        {tool.privacyClass === 'firm_private' ? 'Firm private' : 'Public'}
                      </Chip>
                    </div>
                    <p className="mt-0.5 text-xs text-ink-muted">{tool.description}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      aria-label={`${tool.label} model`}
                      list="text-ai-model-options"
                      disabled={!isEnabled}
                      value={route.model ?? ''}
                      onChange={e => onChangeToolRoute(tool.id, { model: e.target.value })}
                      placeholder={`Default (${defaultModel || DEEPSEEK_V4_DEFAULT_MODEL})`}
                      className={`${FIELD_INPUT_CLASS} w-56 font-mono text-body-sm`}
                    />
                    <Button
                      disabled={!isEnabled || !textAiConfigured || isTesting}
                      onClick={() => void runToolTest(tool.id, tool.isVision)}
                    >
                      {isTesting ? 'Testing…' : 'Test'}
                    </Button>
                    <Button onClick={() => toggleAdvanced(tool.id)}>{isOpen ? 'Hide' : 'Advanced'}</Button>
                  </div>
                </div>

                {outcome && (
                  <div className={`text-xs ${outcome.ok ? 'text-ok' : 'text-danger'}`}>{outcome.message}</div>
                )}

                {isOpen && (
                  <div className="grid gap-3 border-t border-line pt-2 sm:grid-cols-3">
                    <Field label="Tool fallback model">
                      <input
                        aria-label={`${tool.label} fallback model`}
                        list="text-ai-model-options"
                        value={route.fallbackModel ?? ''}
                        onChange={e => onChangeToolRoute(tool.id, { fallbackModel: e.target.value })}
                        placeholder="Inherit global fallback"
                        className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
                      />
                    </Field>
                    <Field label="API protocol">
                      <select
                        aria-label={`${tool.label} protocol`}
                        value={route.protocol ?? 'auto'}
                        onChange={e => onChangeToolRoute(tool.id, { protocol: e.target.value as AiToolProtocolMode })}
                        className={FIELD_INPUT_CLASS}
                      >
                        <option value="auto">Auto-detect</option>
                        <option value="openai">OpenAI (/chat/completions)</option>
                        <option value="anthropic">Anthropic (/v1/messages)</option>
                      </select>
                    </Field>
                    {tool.supportsGeminiOverride && (
                      <Field label="Engine preference">
                        <select
                          aria-label={`${tool.label} provider`}
                          value={route.provider ?? 'auto'}
                          onChange={e => onChangeToolRoute(tool.id, { provider: e.target.value as AiToolProviderMode })}
                          className={FIELD_INPUT_CLASS}
                        >
                          <option value="auto">Auto (Text AI, Gemini fallback)</option>
                          <option value="text_ai">Text AI only / first</option>
                          <option value="gemini">Gemini only</option>
                        </select>
                      </Field>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </DataSection>
  );
}
