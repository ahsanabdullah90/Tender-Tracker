import { useEffect, useState } from 'react';
import {
  AI_PROVIDER_LABELS,
  CLAUDE_DEFAULT_MODEL,
  CLAUDE_MODEL_SUGGESTIONS,
  DEEPSEEK_MODEL_SUGGESTIONS,
  DEEPSEEK_V4_DEFAULT_MODEL,
  GEMINI_CANDIDATE_MODELS,
  OPENAI_COMPAT_BASE_URL_SUGGESTIONS,
  type AiConnectionSummary,
  type AiProviderId
} from '../../../shared/aiTools';
import { asErrorLike } from '../../../shared/errors.js';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { Field } from './shared';

/** One neutral line per connection: where the key is sent. */
const PROVIDER_NOTES: Record<AiProviderId, string> = {
  deepseek: 'Uses api.deepseek.com.',
  claude: 'Uses api.anthropic.com.',
  gemini: 'Google AI Studio key from aistudio.google.com.',
  openai_compat: 'Any OpenAI-style service, such as OpenRouter or OpenCode Go.'
};

const KEY_PLACEHOLDERS: Record<AiProviderId, string> = {
  deepseek: 'Paste sk-… key',
  claude: 'Paste sk-ant-… key',
  gemini: 'Paste AIza… key',
  openai_compat: 'Paste the service key'
};

const MODEL_PLACEHOLDERS: Record<AiProviderId, string> = {
  deepseek: DEEPSEEK_V4_DEFAULT_MODEL,
  claude: CLAUDE_DEFAULT_MODEL,
  gemini: 'Automatic (fastest available)',
  openai_compat: 'e.g. deepseek/deepseek-v4-flash'
};

/** Datalist id of each connection's model suggestions, shared with "Which AI each feature uses". */
export function aiModelListId(provider: AiProviderId): string {
  return `ai-models-${provider}`;
}

const BASE_URL_LIST_ID = 'ai-openai-compat-base-urls';

/** Model suggestions per connection; models fetched from the OpenAI-compatible service come first. */
export function AiModelDatalists({ compatModels }: { compatModels: string[] }) {
  const lists: Record<AiProviderId, readonly string[]> = {
    deepseek: DEEPSEEK_MODEL_SUGGESTIONS,
    claude: CLAUDE_MODEL_SUGGESTIONS,
    gemini: GEMINI_CANDIDATE_MODELS,
    openai_compat: compatModels
  };
  return (
    <>
      {(Object.keys(lists) as AiProviderId[]).map(provider => (
        <datalist key={provider} id={aiModelListId(provider)}>
          {lists[provider].map(id => (
            <option key={id} value={id} />
          ))}
        </datalist>
      ))}
      <datalist id={BASE_URL_LIST_ID}>
        {OPENAI_COMPAT_BASE_URL_SUGGESTIONS.map(url => (
          <option key={url} value={url} />
        ))}
      </datalist>
    </>
  );
}

/**
 * Attributes that keep password managers from filling an API key field (and the field before it) with a
 * saved login: an autofilled value would look like an unsaved change.
 */
const NO_AUTOFILL_KEY_PROPS = {
  autoComplete: 'new-password',
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other'
} as const;

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

const STATUS_CHIP_CLASS = 'shrink-0 whitespace-nowrap';

export function connectionStatusChip(summary: AiConnectionSummary | undefined) {
  if (summary?.status === 'connected')
    return (
      <Chip tone="ok" className={STATUS_CHIP_CLASS}>
        Connected
      </Chip>
    );
  if (summary?.status === 'cooling_down')
    return (
      <Chip tone="warn" className={STATUS_CHIP_CLASS}>
        Cooling down
      </Chip>
    );
  return <Chip className={STATUS_CHIP_CLASS}>Not connected</Chip>;
}

interface AiConnectionCardProps {
  provider: AiProviderId;
  summary: AiConnectionSummary | undefined;
  /** Called with the saved connection after Save or Remove key. */
  onSaved: (summary: AiConnectionSummary) => void;
  onMessage: (msg: string) => void;
  /** OpenAI-compatible only: models listed by the service, for the model suggestions. */
  onModelsFetched?: (models: string[]) => void;
  /** Reports whether a field differs from what is saved. */
  onDirtyChange?: (provider: AiProviderId, dirty: boolean) => void;
}

/** One AI connection: status, key, model (and base URL for OpenAI-compatible), with Save, Test and Remove key. */
export function AiConnectionCard({
  provider,
  summary,
  onSaved,
  onMessage,
  onModelsFetched,
  onDirtyChange
}: AiConnectionCardProps) {
  const label = AI_PROVIDER_LABELS[provider];
  const isCompat = provider === 'openai_compat';
  const isClaude = provider === 'claude';
  const savedModel = summary?.model ?? '';
  const savedBaseUrl = summary?.baseUrl ?? '';
  const savedWorkspaceId = summary?.workspaceId ?? '';
  const configured = Boolean(summary?.configured);

  // Drafts: '' / null mean "unchanged", so a freshly loaded card is never dirty.
  const [keyDraft, setKeyDraft] = useState('');
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const [baseUrlDraft, setBaseUrlDraft] = useState<string | null>(null);
  const model = modelDraft ?? savedModel;
  const baseUrl = baseUrlDraft ?? savedBaseUrl;
  const [workspaceDraft, setWorkspaceDraft] = useState<string | null>(null);
  const workspaceId = workspaceDraft ?? savedWorkspaceId;
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const dirty =
    keyDraft.trim() !== '' ||
    model.trim() !== savedModel ||
    (isCompat && normalizeBaseUrl(baseUrl) !== normalizeBaseUrl(savedBaseUrl)) ||
    (isClaude && workspaceId.trim() !== savedWorkspaceId);

  useEffect(() => {
    onDirtyChange?.(provider, dirty);
  }, [provider, dirty, onDirtyChange]);

  const save = async (opts: { removeKey?: boolean } = {}) => {
    setSaving(true);
    try {
      const body = opts.removeKey
        ? { provider, apiKey: '' }
        : {
            provider,
            model: model.trim(),
            ...(keyDraft.trim() ? { apiKey: keyDraft.trim() } : {}),
            ...(isCompat && normalizeBaseUrl(baseUrl) ? { baseUrl: normalizeBaseUrl(baseUrl) } : {}),
            ...(isClaude && workspaceId.trim() !== savedWorkspaceId ? { workspaceId: workspaceId.trim() } : {})
          };
      const data = await apiMutate<{ connection?: AiConnectionSummary; message?: string }>(
        '/api/ai/connection',
        'POST',
        body
      );
      if (data.connection) onSaved(data.connection);
      setKeyDraft('');
      setModelDraft(null);
      setBaseUrlDraft(null);
      setWorkspaceDraft(null);
      setResult(null);
      onMessage(data.message || `${label} saved.`);
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught)?.message || `Could not save ${label}.`);
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      const res = await apiMutate<{ ok?: boolean; message?: string }>('/api/ai/test', 'POST', {
        provider,
        ...(model.trim() ? { model: model.trim() } : {}),
        mode: 'text'
      });
      setResult({ ok: Boolean(res.ok), message: res.message || (res.ok ? 'OK' : 'Test failed.') });
    } catch (errCaught) {
      setResult({ ok: false, message: asErrorLike(errCaught)?.message || 'Test request failed.' });
    } finally {
      setTesting(false);
    }
  };

  const fetchModels = async () => {
    setFetching(true);
    try {
      const data = await apiMutate<{ models?: string[] }>('/api/ai/models', 'POST', {
        provider,
        ...(normalizeBaseUrl(baseUrl) ? { baseUrl: normalizeBaseUrl(baseUrl) } : {})
      });
      const models = Array.isArray(data.models) ? data.models : [];
      onModelsFetched?.(models);
      onMessage(
        models.length > 0 ? `Loaded ${models.length} model(s) from ${label}.` : 'The service listed no models.'
      );
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught)?.message || 'Could not fetch models.');
    } finally {
      setFetching(false);
    }
  };

  const keyHint =
    summary?.keySource === 'env'
      ? `Key from .env (${summary.maskedKey ?? 'set'})`
      : configured
        ? `Saved key ${summary?.maskedKey ?? ''}`.trim()
        : undefined;
  const canSave = dirty && (configured || keyDraft.trim() !== '');

  return (
    <form
      data-testid={`ai-connection-${provider}`}
      aria-label={`${label} connection`}
      autoComplete="off"
      onSubmit={e => {
        e.preventDefault();
        if (canSave && !saving) void save();
      }}
      className="flex h-full flex-col gap-3 rounded-lg border border-line bg-surface p-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-ink">{label}</h3>
          <p className="mt-0.5 text-xs text-ink-muted">{PROVIDER_NOTES[provider]}</p>
        </div>
        {connectionStatusChip(summary)}
      </div>

      <Field label="API key" hint={keyHint}>
        <input
          type="password"
          {...NO_AUTOFILL_KEY_PROPS}
          value={keyDraft}
          onChange={e => setKeyDraft(e.target.value)}
          placeholder={configured ? 'Paste a new key to replace it' : KEY_PLACEHOLDERS[provider]}
          className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
        />
      </Field>

      {isCompat && (
        <Field label="Base URL">
          <input
            type="url"
            autoComplete="off"
            list={BASE_URL_LIST_ID}
            value={baseUrl}
            onChange={e => setBaseUrlDraft(e.target.value)}
            placeholder={OPENAI_COMPAT_BASE_URL_SUGGESTIONS[0]}
            className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
          />
        </Field>
      )}

      {isClaude && (
        <Field label="Workspace ID" hint="Optional. Needed for keys not scoped to a workspace.">
          <input
            autoComplete="off"
            value={workspaceId}
            onChange={e => setWorkspaceDraft(e.target.value)}
            placeholder="wrkspc_…"
            className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
          />
        </Field>
      )}

      <Field label="Model">
        <input
          autoComplete="off"
          list={aiModelListId(provider)}
          value={model}
          onChange={e => setModelDraft(e.target.value)}
          placeholder={MODEL_PLACEHOLDERS[provider]}
          className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
        />
      </Field>

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        <Button type="submit" variant="primary" size="sm" disabled={saving || !canSave}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
        <Button size="sm" disabled={testing || !configured} onClick={() => void test()}>
          {testing ? 'Testing…' : 'Test'}
        </Button>
        {isCompat && (
          <Button size="sm" disabled={fetching || !configured} onClick={() => void fetchModels()}>
            {fetching ? 'Fetching…' : 'Fetch models'}
          </Button>
        )}
        {summary?.keySource === 'own' && (
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => void save({ removeKey: true })}>
            Remove key
          </Button>
        )}
      </div>
      {result && (
        <p role="status" className={`text-xs ${result.ok ? 'text-ok' : 'text-danger'}`}>
          {result.message}
        </p>
      )}
    </form>
  );
}
