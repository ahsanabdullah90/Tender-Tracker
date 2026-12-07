import { useState } from 'react';
import {
  AI_TOOL_DEFINITIONS,
  CLAUDE_DEFAULT_MODEL,
  isDeepSeekOpenAiEndpoint,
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
import { CLAUDE_MODEL_DATALIST_ID } from './ClaudeSettingsSection';

interface ToolModelRoutingPanelProps {
  baseUrl: string;
  defaultModel: string;
  toolModels: AiToolRoutingMap;
  fetchedModels: string[];
  textAiConfigured: boolean;
  /** Dedicated Anthropic Claude key saved; Claude-routed features use it and claudeModel. */
  claudeConfigured?: boolean;
  claudeModel?: string;
  /** Gemini key saved; used only for the "no key at all" note. */
  geminiConfigured?: boolean;
  /** Extra classes for the card, e.g. to span both settings columns on wide screens. */
  className?: string;
  saving: boolean;
  dirty: boolean;
  onChangeToolRoute: (toolId: AiToolId, patch: Partial<AiToolRouteConfig>) => void;
  onApplyDeepSeekSplit: () => void;
  onApplyDeepSeekWithOffPeak?: () => void;
  onResetAll: () => void;
  onSave: () => Promise<void>;
}

/** Feature | Engine | Model | buttons on one line once the card itself is wide enough (container query). */
const ROW_GRID_CLASS = '@4xl:grid-cols-[minmax(0,1fr)_14rem_17rem_auto]';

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
  claudeConfigured = false,
  claudeModel = CLAUDE_DEFAULT_MODEL,
  geminiConfigured = false,
  className,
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

  // DeepSeek's /v1 endpoint only speaks the OpenAI format, so the API format choice is for other gateways.
  const showGatewayFormat = !isDeepSeekOpenAiEndpoint(baseUrl);

  // Models are per engine: switching to or from Claude clears a model picked for the other engine.
  const changeEngine = (toolId: AiToolId, route: AiToolRouteConfig, next: AiToolProviderMode) => {
    const crossesClaude = (route.provider === 'claude') !== (next === 'claude');
    onChangeToolRoute(toolId, { provider: next, ...(crossesClaude ? { model: '', fallbackModel: '' } : {}) });
  };

  const runToolTest = async (toolId: AiToolId, isVision?: boolean) => {
    const route = toolModels[toolId];
    const onClaude = route?.provider === 'claude';
    const targetModel = route?.model?.trim() || (onClaude ? claudeModel : defaultModel.trim());
    setTestingTool(toolId);
    try {
      const res = await apiMutate<{ ok?: boolean; message?: string }>('/api/ai/test', 'POST', {
        model: targetModel || undefined,
        ...(onClaude
          ? { provider: 'claude' }
          : { baseUrl: baseUrl.trim() || undefined, protocol: route?.protocol ?? 'auto' }),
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
      title="Which AI each feature uses"
      description="Turn each AI feature on or off and pick its engine and model. Auto uses the Text AI engine; choose Anthropic Claude or Gemini where you want them instead. A blank model uses that engine's default."
      className={className}
    >
      <datalist id="text-ai-model-options">
        {suggestions.map(id => (
          <option key={id} value={id} />
        ))}
      </datalist>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <Button onClick={onApplyDeepSeekSplit}>Use recommended DeepSeek models</Button>
            {onApplyDeepSeekWithOffPeak && (
              <Button onClick={onApplyDeepSeekWithOffPeak}>Recommended + 50% off-peak hours</Button>
            )}
            <Button onClick={onResetAll}>Reset all to default</Button>
          </div>
          <Button variant="primary" disabled={saving || !dirty} onClick={() => void onSave()}>
            {saving ? 'Saving…' : 'Save feature choices'}
          </Button>
        </div>

        {!textAiConfigured && !claudeConfigured && !geminiConfigured && (
          <p
            data-testid="ai-no-keys-note"
            className="rounded-lg border border-line bg-surface-2 p-2.5 text-xs text-ink-muted"
          >
            No AI key is saved yet, so these features stay idle. Save a key in the Text AI engine, Anthropic Claude or
            Google Gemini card first.
          </p>
        )}

        <div className="@container divide-y divide-line rounded-lg border border-line bg-surface">
          <div
            aria-hidden="true"
            className={`hidden px-3 py-2 text-xs font-semibold text-ink-muted @4xl:grid ${ROW_GRID_CLASS}`}
          >
            <span>Feature</span>
            <span>Engine</span>
            <span>Model</span>
            <span />
          </div>
          {AI_TOOL_DEFINITIONS.map(tool => {
            const route = toolModels[tool.id] ?? {};
            const isEnabled = route.enabled !== false;
            const isOpen = Boolean(expandedTools[tool.id]);
            const outcome = testResults[tool.id];
            const isTesting = testingTool === tool.id;
            const onClaude = route.provider === 'claude';
            const engineReady = onClaude ? claudeConfigured : textAiConfigured;
            return (
              <div
                key={tool.id}
                data-testid={`tool-route-${tool.id}`}
                className={`space-y-2 p-3 ${isEnabled ? '' : 'opacity-70'}`}
              >
                <div className={`grid items-center gap-3 @lg:grid-cols-2 ${ROW_GRID_CLASS}`}>
                  <div className="min-w-0 @lg:col-span-2 @4xl:col-span-1">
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
                      {onClaude && (
                        <Chip tone={claudeConfigured ? 'ok' : 'warn'}>Claude{claudeConfigured ? '' : ' (no key)'}</Chip>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-ink-muted">{tool.description}</p>
                  </div>

                  <select
                    aria-label={`${tool.label} provider`}
                    disabled={!isEnabled}
                    value={route.provider ?? 'auto'}
                    onChange={e => changeEngine(tool.id, route, e.target.value as AiToolProviderMode)}
                    className={FIELD_INPUT_CLASS}
                  >
                    <option value="auto">
                      {tool.supportsGeminiOverride ? 'Auto (Text AI, then Gemini)' : 'Auto (Text AI engine)'}
                    </option>
                    <option value="text_ai">Text AI engine only</option>
                    <option value="claude">Anthropic Claude{claudeConfigured ? '' : ' (add key first)'}</option>
                    {tool.supportsGeminiOverride && <option value="gemini">Gemini only</option>}
                  </select>

                  <input
                    aria-label={`${tool.label} model`}
                    list={onClaude ? CLAUDE_MODEL_DATALIST_ID : 'text-ai-model-options'}
                    disabled={!isEnabled}
                    value={route.model ?? ''}
                    onChange={e => onChangeToolRoute(tool.id, { model: e.target.value })}
                    placeholder={`Default (${onClaude ? claudeModel : defaultModel || DEEPSEEK_V4_DEFAULT_MODEL})`}
                    className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
                  />

                  <div className="flex items-center gap-2 @lg:col-span-2 @4xl:col-span-1 @4xl:justify-end">
                    <Button
                      disabled={!isEnabled || !engineReady || isTesting}
                      onClick={() => void runToolTest(tool.id, tool.isVision)}
                    >
                      {isTesting ? 'Testing…' : 'Test'}
                    </Button>
                    <Button aria-expanded={isOpen} onClick={() => toggleAdvanced(tool.id)}>
                      {isOpen ? 'Hide' : 'Advanced'}
                    </Button>
                  </div>
                </div>

                {outcome && (
                  <div className={`text-xs ${outcome.ok ? 'text-ok' : 'text-danger'}`}>{outcome.message}</div>
                )}

                {isOpen && (
                  <div className="grid gap-3 border-t border-line pt-2 sm:grid-cols-2">
                    <Field label="Fallback model for this feature">
                      <input
                        aria-label={`${tool.label} fallback model`}
                        list={onClaude ? CLAUDE_MODEL_DATALIST_ID : 'text-ai-model-options'}
                        value={route.fallbackModel ?? ''}
                        onChange={e => onChangeToolRoute(tool.id, { fallbackModel: e.target.value })}
                        placeholder="Same as the engine's fallback"
                        className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
                      />
                    </Field>
                    {showGatewayFormat && !onClaude && (
                      <Field label="Gateway API format">
                        <select
                          aria-label={`${tool.label} protocol`}
                          value={route.protocol ?? 'auto'}
                          onChange={e => onChangeToolRoute(tool.id, { protocol: e.target.value as AiToolProtocolMode })}
                          className={FIELD_INPUT_CLASS}
                        >
                          <option value="auto">Auto-detect</option>
                          <option value="openai">OpenAI (/chat/completions)</option>
                          <option value="anthropic">Anthropic (/v1/messages) on this gateway</option>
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
