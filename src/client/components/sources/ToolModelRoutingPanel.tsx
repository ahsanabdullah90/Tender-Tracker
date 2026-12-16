import { useEffect, useState } from 'react';
import {
  AI_PROVIDER_LABELS,
  AI_TOOL_DEFINITIONS,
  AI_TOOL_IDS,
  CLAUDE_DEFAULT_MODEL,
  DEEPSEEK_V4_DEFAULT_MODEL,
  RECOMMENDED_TOOL_ROUTING,
  describeAiModel,
  type AiConnectionsMap,
  type AiProviderId,
  type AiToolDefinition,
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
import { aiModelListId } from './AiConnectionCard';

interface ToolModelRoutingPanelProps {
  connections: AiConnectionsMap | undefined;
  /** Feature choices as saved on the server. */
  savedToolModels: AiToolRoutingMap;
  onSaved: (toolModels: AiToolRoutingMap) => void;
  onMessage: (msg: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Extra classes for the card, e.g. to span both settings columns on wide screens. */
  className?: string;
}

/** Feature | Engine | Model | buttons on one line once the card itself is wide enough (container query). */
const ROW_GRID_CLASS = '@4xl:grid-cols-[minmax(0,1fr)_16rem_17rem_auto]';

/** Engine choices after Auto, in menu order. Gemini is offered only on features that allow it. */
const ENGINE_ORDER: readonly AiProviderId[] = ['deepseek', 'claude', 'openai_compat', 'gemini'];

const FALLBACK_DEFAULT_MODELS: Record<AiProviderId, string> = {
  deepseek: DEEPSEEK_V4_DEFAULT_MODEL,
  claude: CLAUDE_DEFAULT_MODEL,
  gemini: 'automatic',
  openai_compat: ''
};

interface TestOutcome {
  ok: boolean;
  message: string;
}

/** Drops empty and default values so two equal choices always compare equal. */
function cleanRoute(route: AiToolRouteConfig | undefined): AiToolRouteConfig {
  const cleaned: AiToolRouteConfig = {};
  if (!route) return cleaned;
  if (route.enabled === false) cleaned.enabled = false;
  if (route.model?.trim()) cleaned.model = route.model.trim();
  if (route.fallbackModel?.trim()) cleaned.fallbackModel = route.fallbackModel.trim();
  // An explicit Auto is kept: it stops the recommended routing from filling the feature in.
  if (route.provider) cleaned.provider = route.provider;
  if (route.fallbackProvider) cleaned.fallbackProvider = route.fallbackProvider;
  if (route.protocol && route.protocol !== 'auto') cleaned.protocol = route.protocol;
  return cleaned;
}

/** Plain-words backup, e.g. "Backup: DeepSeek Flash"; null when the feature has none. */
function describeBackup(route: AiToolRouteConfig): string | null {
  const model = route.fallbackModel?.trim();
  if (route.fallbackProvider) return `Backup: ${describeAiModel(route.fallbackProvider, model)}`;
  return model ? `Backup: ${model}` : null;
}

/** Backup AIs a feature may use: firm-private ones only Claude, Vision ones only Claude; never its own engine. */
function backupChoices(tool: AiToolDefinition, connection: AiProviderId | null): AiProviderId[] {
  const allowed: readonly AiProviderId[] =
    tool.privacyClass === 'firm_private' || tool.isVision
      ? ['claude']
      : ENGINE_ORDER.filter(p => p !== 'gemini' || tool.supportsGeminiOverride);
  return allowed.filter(p => p !== connection);
}

function routesEqual(a: AiToolRoutingMap, b: AiToolRoutingMap): boolean {
  return AI_TOOL_IDS.every(id => JSON.stringify(cleanRoute(a[id])) === JSON.stringify(cleanRoute(b[id])));
}

/** Which AI the feature reaches: its pinned connection, or for Auto the first connected one in Auto order. */
function resolveConnection(
  tool: AiToolDefinition,
  provider: AiToolProviderMode | undefined,
  isConnected: (p: AiProviderId) => boolean
): AiProviderId | null {
  // Firm-private features run on Claude only, and stay off without a Claude key.
  if (tool.privacyClass === 'firm_private') return 'claude';
  if (provider && provider !== 'auto') return provider;
  if (tool.isVision && tool.supportsGeminiOverride && isConnected('gemini')) return 'gemini';
  if (isConnected('deepseek')) return 'deepseek';
  if (isConnected('openai_compat')) return 'openai_compat';
  if (tool.supportsGeminiOverride && isConnected('gemini')) return 'gemini';
  if (tool.id === 'vision_ocr' && isConnected('claude')) return 'claude';
  return null;
}

/** "Which AI each feature uses": on/off, engine and model per feature, saved together. */
export function ToolModelRoutingPanel({
  connections,
  savedToolModels,
  onSaved,
  onMessage,
  onDirtyChange,
  className
}: ToolModelRoutingPanelProps) {
  // `null` shows the saved choices; a map is an unsaved edit.
  const [draft, setDraft] = useState<AiToolRoutingMap | null>(null);
  const toolModels = draft ?? savedToolModels;
  const dirty = draft !== null && !routesEqual(draft, savedToolModels);
  const [saving, setSaving] = useState(false);
  const [expandedTools, setExpandedTools] = useState<Partial<Record<AiToolId, boolean>>>({});
  const [testingTool, setTestingTool] = useState<AiToolId | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<AiToolId, TestOutcome>>>({});

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const isConnected = (provider: AiProviderId) => Boolean(connections?.[provider]?.configured);
  const anyConnected = ENGINE_ORDER.some(isConnected);

  const updateRoute = (toolId: AiToolId, patch: Partial<AiToolRouteConfig>) => {
    setDraft(prev => {
      const base = prev ?? savedToolModels;
      const cleaned = cleanRoute({ ...base[toolId], ...patch });
      const next = { ...base };
      if (Object.keys(cleaned).length > 0) next[toolId] = cleaned;
      else delete next[toolId];
      return next;
    });
  };

  // Models belong to one connection: moving a feature to another AI clears the models picked for the old one.
  const changeEngine = (tool: AiToolDefinition, route: AiToolRouteConfig, next: AiToolProviderMode) => {
    const before = resolveConnection(tool, route.provider, isConnected);
    const after = resolveConnection(tool, next, isConnected);
    const backupClash = route.fallbackProvider && route.fallbackProvider === after;
    updateRoute(tool.id, {
      provider: next,
      ...(before !== after ? { model: '', protocol: 'auto' } : {}),
      // A backup model on the old engine (no backup AI) or a backup equal to the new engine is dropped.
      ...((before !== after && !route.fallbackProvider) || backupClash
        ? { fallbackModel: '', fallbackProvider: undefined }
        : {})
    });
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const data = await apiMutate<{ toolModels?: AiToolRoutingMap; message?: string }>('/api/ai/tool-models', 'POST', {
        toolModels: draft
      });
      onSaved(data.toolModels ?? {});
      setDraft(null);
      onMessage(data.message || 'Feature choices saved.');
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught)?.message || 'Could not save feature choices.');
    } finally {
      setSaving(false);
    }
  };

  const runToolTest = async (tool: AiToolDefinition, connection: AiProviderId) => {
    const route = toolModels[tool.id];
    setTestingTool(tool.id);
    try {
      const res = await apiMutate<{ ok?: boolean; message?: string }>('/api/ai/test', 'POST', {
        provider: connection,
        ...(route?.model?.trim() ? { model: route.model.trim() } : {}),
        ...(connection === 'openai_compat' ? { protocol: route?.protocol ?? 'auto' } : {}),
        mode: tool.isVision && connection !== 'gemini' ? 'vision' : 'text'
      });
      setTestResults(prev => ({
        ...prev,
        [tool.id]: { ok: Boolean(res.ok), message: res.message || (res.ok ? 'OK' : 'Test failed.') }
      }));
    } catch (errCaught) {
      setTestResults(prev => ({
        ...prev,
        [tool.id]: { ok: false, message: asErrorLike(errCaught)?.message || 'Test request failed.' }
      }));
    } finally {
      setTestingTool(null);
    }
  };

  return (
    <DataSection
      title="Which AI each feature uses"
      description="Turn each feature on or off and pick its AI. Features you have not set use the recommended AI once its key is added. For public-tender features Auto uses DeepSeek, then OpenRouter / other OpenAI-compatible (Gemini too where a feature allows it); firm-private features on Auto use Claude only and stay off without a Claude key. A backup AI takes over when the main one fails; firm-private features only ever back up to Claude."
      className={className}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setDraft(RECOMMENDED_TOOL_ROUTING)}>Use recommended</Button>
            <Button
              onClick={() =>
                // Public-tender features only: firm-private ones keep their choice (Auto for them means Claude).
                setDraft(
                  Object.fromEntries(
                    AI_TOOL_DEFINITIONS.map(tool =>
                      tool.privacyClass === 'firm_private'
                        ? [tool.id, toolModels[tool.id] ?? RECOMMENDED_TOOL_ROUTING[tool.id] ?? { provider: 'claude' }]
                        : [tool.id, { provider: 'auto' }]
                    )
                  ) as AiToolRoutingMap
                )
              }
            >
              Reset public features to Auto
            </Button>
          </div>
          <Button variant="primary" disabled={saving || !dirty} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save feature choices'}
          </Button>
        </div>

        {!anyConnected && (
          <p
            data-testid="ai-no-keys-note"
            className="rounded-lg border border-line bg-surface-2 p-2.5 text-xs text-ink-muted"
          >
            No AI is connected yet, so these features stay idle. Add a key in Connections above first.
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
            const connection = resolveConnection(tool, route.provider, isConnected);
            const engineReady = connection !== null && isConnected(connection);
            const claudeOnly = tool.privacyClass === 'firm_private';
            const engines = claudeOnly
              ? (['claude'] as const)
              : ENGINE_ORDER.filter(p => p !== 'gemini' || tool.supportsGeminiOverride);
            const defaultModel = connection
              ? connections?.[connection]?.model || FALLBACK_DEFAULT_MODELS[connection]
              : '';
            const pinnedButOff = !claudeOnly && route.provider && route.provider !== 'auto' && !engineReady;
            // Firm-private features need a Claude key; without one they stay off.
            const needsClaudeKey = claudeOnly && !engineReady;
            const backupText = describeBackup(route);
            const backups = backupChoices(tool, connection);
            const backupConnection = route.fallbackProvider ?? connection;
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
                          onChange={e => updateRoute(tool.id, { enabled: e.target.checked })}
                        />
                        <span>{isEnabled ? 'On' : 'Off'}</span>
                      </label>
                      <span className="text-sm font-semibold text-ink">{tool.label}</span>
                      <Chip tone={tool.privacyClass === 'firm_private' ? 'warn' : 'neutral'}>
                        {tool.privacyClass === 'firm_private' ? 'Firm private' : 'Public'}
                      </Chip>
                      {pinnedButOff && <Chip tone="warn">Not connected</Chip>}
                      {needsClaudeKey && <Chip tone="warn">Needs a Claude key</Chip>}
                    </div>
                    <p className="mt-0.5 text-xs text-ink-muted">{tool.description}</p>
                    {backupText && (
                      <p data-testid={`tool-backup-${tool.id}`} className="mt-0.5 text-xs text-ink-muted">
                        {backupText}
                      </p>
                    )}
                  </div>

                  <select
                    aria-label={`${tool.label} engine`}
                    disabled={!isEnabled}
                    value={claudeOnly ? 'claude' : (route.provider ?? 'auto')}
                    onChange={e => changeEngine(tool, route, e.target.value as AiToolProviderMode)}
                    className={FIELD_INPUT_CLASS}
                  >
                    {!claudeOnly && (
                      <option value="auto">
                        Auto
                        {connection && (route.provider ?? 'auto') === 'auto'
                          ? ` (${AI_PROVIDER_LABELS[connection]})`
                          : ''}
                      </option>
                    )}
                    {engines.map(provider => {
                      const connected = isConnected(provider);
                      return (
                        <option key={provider} value={provider} disabled={!connected && route.provider !== provider}>
                          {AI_PROVIDER_LABELS[provider]}
                          {connected ? '' : ' (not connected)'}
                        </option>
                      );
                    })}
                  </select>

                  <input
                    aria-label={`${tool.label} model`}
                    autoComplete="off"
                    list={connection ? aiModelListId(connection) : undefined}
                    disabled={!isEnabled || connection === null}
                    value={route.model ?? ''}
                    onChange={e => updateRoute(tool.id, { model: e.target.value })}
                    placeholder={
                      connection ? `Default${defaultModel ? ` (${defaultModel})` : ''}` : 'Connect an AI first'
                    }
                    className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
                  />

                  <div className="flex items-center gap-2 @lg:col-span-2 @4xl:col-span-1 @4xl:justify-end">
                    <Button
                      disabled={!isEnabled || !engineReady || isTesting}
                      onClick={() => connection && void runToolTest(tool, connection)}
                    >
                      {isTesting ? 'Testing…' : 'Test'}
                    </Button>
                    <Button
                      aria-expanded={isOpen}
                      onClick={() => setExpandedTools(prev => ({ ...prev, [tool.id]: !prev[tool.id] }))}
                    >
                      {isOpen ? 'Hide' : 'Advanced'}
                    </Button>
                  </div>
                </div>

                {outcome && (
                  <p role="status" className={`text-xs ${outcome.ok ? 'text-ok' : 'text-danger'}`}>
                    {outcome.message}
                  </p>
                )}

                {isOpen && (
                  <div className="grid gap-3 border-t border-line pt-2 sm:grid-cols-2">
                    <Field label="Backup AI if the main one fails">
                      <select
                        aria-label={`${tool.label} backup AI`}
                        value={route.fallbackProvider ?? ''}
                        onChange={e =>
                          updateRoute(tool.id, {
                            fallbackProvider: (e.target.value || undefined) as AiProviderId | undefined,
                            fallbackModel: ''
                          })
                        }
                        className={FIELD_INPUT_CLASS}
                      >
                        <option value="">Same AI (backup model only)</option>
                        {backups.map(p => (
                          <option key={p} value={p}>
                            {AI_PROVIDER_LABELS[p]}
                            {isConnected(p) ? '' : ' (not connected)'}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Backup model">
                      <input
                        aria-label={`${tool.label} fallback model`}
                        autoComplete="off"
                        disabled={backupConnection === 'gemini'}
                        list={backupConnection ? aiModelListId(backupConnection) : undefined}
                        value={route.fallbackModel ?? ''}
                        onChange={e => updateRoute(tool.id, { fallbackModel: e.target.value })}
                        placeholder="None"
                        className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
                      />
                    </Field>
                    {connection === 'openai_compat' && (
                      <Field label="API format">
                        <select
                          aria-label={`${tool.label} protocol`}
                          value={route.protocol ?? 'auto'}
                          onChange={e => updateRoute(tool.id, { protocol: e.target.value as AiToolProtocolMode })}
                          className={FIELD_INPUT_CLASS}
                        >
                          <option value="auto">Auto-detect</option>
                          <option value="openai">OpenAI (/chat/completions)</option>
                          <option value="anthropic">Anthropic (/v1/messages) on this service</option>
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
