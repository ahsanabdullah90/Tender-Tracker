import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import {
  AI_PROVIDER_IDS,
  type AiConnectionSummary,
  type AiConnectionsMap,
  type AiProviderId
} from '../../src/shared/aiTools.js';
import { AiSettingsPanel } from '../../src/client/components/sources/AiSettingsPanel.js';
import type { StorageSummary } from '../../src/client/components/sources/shared.js';

const BASE_URLS: Record<AiProviderId, string> = {
  deepseek: 'https://api.deepseek.com/v1',
  claude: 'https://api.anthropic.com/v1',
  gemini: '',
  openai_compat: ''
};

function connection(provider: AiProviderId, overrides: Partial<AiConnectionSummary> = {}): AiConnectionSummary {
  return {
    provider,
    configured: false,
    maskedKey: null,
    keySource: null,
    model: provider === 'deepseek' ? 'deepseek-flash' : provider === 'claude' ? 'claude-sonnet-5-5' : '',
    baseUrl: BASE_URLS[provider],
    status: 'not_connected',
    ...overrides
  };
}

const CONNECTED = { configured: true, keySource: 'own', status: 'connected' } as const;

function connections(connected: Partial<Record<AiProviderId, Partial<AiConnectionSummary>>> = {}): AiConnectionsMap {
  return Object.fromEntries(
    AI_PROVIDER_IDS.map(p => [p, connection(p, connected[p] ? { ...CONNECTED, ...connected[p] } : {})])
  ) as AiConnectionsMap;
}

function makeStorage(overrides: Partial<StorageSummary> = {}): StorageSummary {
  return {
    total_bytes: 1024,
    passed_bytes: 0,
    passed_tenders: 0,
    tenders_with_documents: 1,
    ai_connections: connections({ deepseek: { maskedKey: 'sk-••••9999' }, gemini: { maskedKey: 'AIza••••1234' } }),
    ai_tool_models: {},
    claude_vision: { configured: false, available: false },
    openai_vision: { configured: false, available: false },
    ingest_budgets: {
      upfrontTimeBudgetSec: 300,
      maxFileMb: 25,
      visionCallsPerScan: 20,
      visionCallsPerDay: 100,
      dailyVisionUsed: 0,
      aiTextCallsPerDay: 150,
      dailyAiTextUsed: 0,
      keywordAssistEnabled: true,
      keywordCallsPerDay: 30,
      dailyKeywordUsed: 0
    },
    ...overrides
  };
}

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

const props = () => ({
  onStorageChange: vi.fn(),
  onMessage: vi.fn(),
  onReload: vi.fn().mockResolvedValue(undefined)
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Settings & data > AI Tools', () => {
  it('shows one neutral card per connection, with a base URL only on the OpenAI-compatible card', () => {
    render(<AiSettingsPanel storage={makeStorage()} {...props()} />);

    const cards = within(screen.getByTestId('ai-connections')).getAllByRole('form');
    expect(cards.map(c => within(c).getByRole('heading', { level: 3 }).textContent)).toEqual([
      'DeepSeek',
      'Anthropic Claude',
      'Google Gemini',
      'OpenRouter / other OpenAI-compatible'
    ]);
    expect(within(screen.getByTestId('ai-connection-deepseek')).getByText('Connected')).toBeInTheDocument();
    expect(within(screen.getByTestId('ai-connection-claude')).getByText('Not connected')).toBeInTheDocument();
    expect(within(screen.getByTestId('ai-connection-openai_compat')).getByLabelText('Base URL')).toBeInTheDocument();
    for (const provider of ['deepseek', 'claude', 'gemini'] as const) {
      expect(within(screen.getByTestId(`ai-connection-${provider}`)).queryByLabelText('Base URL')).toBeNull();
    }
    expect(screen.queryByText(/Text AI engine/i)).toBeNull();
  });

  it('keeps password managers away from key fields so a filled login never reads as an unsaved change', () => {
    render(<AiSettingsPanel storage={makeStorage()} {...props()} />);
    for (const provider of AI_PROVIDER_IDS) {
      const key = within(screen.getByTestId(`ai-connection-${provider}`)).getByLabelText(/API key/);
      expect(key).toHaveAttribute('type', 'password');
      expect(key).toHaveAttribute('autocomplete', 'new-password');
      expect(key).toHaveAttribute('data-1p-ignore', 'true');
      expect(key).toHaveAttribute('data-lpignore', 'true');
    }
  });

  it('reports no unsaved changes on load or after saving a Claude key (false "Unsaved changes" banner)', async () => {
    const user = userEvent.setup();
    const onDirtyChange = vi.fn();
    const saved = makeStorage({
      ai_connections: connections({
        deepseek: { maskedKey: 'sk-••••9999' },
        gemini: { maskedKey: 'AIza••••1234', model: 'gemini-3.5-flash' },
        openai_compat: { baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-v4-flash' }
      }),
      ai_tool_models: {
        proposal_studio: { provider: 'deepseek', model: 'deepseek-v4-pro' },
        auto_brief: { enabled: false }
      }
    });
    const claudeSaved = connection('claude', { ...CONNECTED, maskedKey: 'sk-a••••4321' });
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        jsonResponse({ success: true, connection: claudeSaved, message: 'Anthropic Claude connected.' })
      );

    function Harness() {
      const [storage, setStorage] = useState<StorageSummary | null>(saved);
      return (
        <AiSettingsPanel
          storage={storage}
          onStorageChange={setStorage}
          onMessage={vi.fn()}
          onReload={vi.fn().mockResolvedValue(undefined)}
          onDirtyChange={onDirtyChange}
        />
      );
    }
    render(<Harness />);
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    const claudeCard = screen.getByTestId('ai-connection-claude');
    await user.type(within(claudeCard).getByLabelText(/API key/), 'sk-ant-new-key-4321');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await user.click(within(claudeCard).getByRole('button', { name: 'Save' }));

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/ai/connection',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ provider: 'claude', model: 'claude-sonnet-5-5', apiKey: 'sk-ant-new-key-4321' })
      })
    );
    expect(within(claudeCard).getByText('Connected')).toBeInTheDocument();
    expect(within(claudeCard).getByLabelText(/API key/)).toHaveValue('');
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));

    await user.type(within(claudeCard).getByLabelText(/Workspace ID/), 'wrkspc_01Abc');
    await user.click(within(claudeCard).getByRole('button', { name: 'Save' }));
    expect(fetchSpy).toHaveBeenLastCalledWith(
      '/api/ai/connection',
      expect.objectContaining({
        body: JSON.stringify({ provider: 'claude', model: 'claude-sonnet-5-5', workspaceId: 'wrkspc_01Abc' })
      })
    );
  });

  it('keeps an edited model when the saved settings reload', async () => {
    const user = userEvent.setup();
    const p = props();
    const { rerender } = render(<AiSettingsPanel storage={makeStorage()} {...p} />);
    const modelInput = within(screen.getByTestId('ai-connection-deepseek')).getByLabelText('Model');
    await user.clear(modelInput);
    await user.type(modelInput, 'deepseek-v4-pro');

    const reloaded = makeStorage();
    reloaded.ai_connections!.deepseek.model = 'server-reset-model';
    rerender(<AiSettingsPanel storage={reloaded} {...p} />);
    expect(modelInput).toHaveValue('deepseek-v4-pro');
  });

  it('shows the Claude Test failure reason from the provider', async () => {
    const user = userEvent.setup();
    vi.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ ok: false, message: 'Test failed: claude-sonnet-5-5: HTTP 401: invalid x-api-key' })
    );
    render(
      <AiSettingsPanel
        storage={makeStorage({ ai_connections: connections({ claude: { maskedKey: 'sk-a••••4321' } }) })}
        {...props()}
      />
    );
    const claudeCard = screen.getByTestId('ai-connection-claude');
    await user.click(within(claudeCard).getByRole('button', { name: 'Test' }));
    expect(within(claudeCard).getByRole('status')).toHaveTextContent('HTTP 401: invalid x-api-key');
  });

  it('offers only connected AIs as engines, hides Gemini where it is not allowed, and clears models when switching', async () => {
    const user = userEvent.setup();
    render(
      <AiSettingsPanel
        storage={makeStorage({
          ai_connections: connections({ deepseek: {}, claude: {} }),
          ai_tool_models: { tender_chat: { provider: 'deepseek', model: 'deepseek-v4-pro' } }
        })}
        {...props()}
      />
    );
    const chatRow = screen.getByTestId('tool-route-tender_chat');
    const engine = within(chatRow).getByLabelText('Tender Document Chat engine');
    expect(within(engine).getByRole('option', { name: 'Auto' })).toBeInTheDocument();
    expect(within(engine).getByRole('option', { name: 'Anthropic Claude' })).not.toBeDisabled();
    expect(
      within(engine).getByRole('option', { name: 'OpenRouter / other OpenAI-compatible (not connected)' })
    ).toBeDisabled();
    expect(within(engine).queryByRole('option', { name: /Google Gemini/ })).toBeNull();
    const summaryEngine = within(screen.getByTestId('tool-route-tender_summary')).getByLabelText(
      'Tender Summary & BidBrief engine'
    );
    expect(within(summaryEngine).getByRole('option', { name: 'Google Gemini (not connected)' })).toBeDisabled();

    const modelInput = within(chatRow).getByLabelText('Tender Document Chat model');
    expect(modelInput).toHaveValue('deepseek-v4-pro');
    await user.selectOptions(engine, 'claude');
    expect(modelInput).toHaveValue('');
    expect(modelInput).toHaveAttribute('placeholder', 'Default (claude-sonnet-5-5)');
    await user.click(within(chatRow).getByRole('button', { name: 'Advanced' }));
    expect(within(chatRow).queryByLabelText('Tender Document Chat protocol')).toBeNull();
  });

  it('lets firm-private features use Claude only, and flags a missing Claude key (D-5b)', async () => {
    const user = userEvent.setup();
    render(
      <AiSettingsPanel
        storage={makeStorage({
          ai_connections: connections({ deepseek: {} }),
          // An older saved choice that pointed a firm-private feature at DeepSeek still shows as Claude.
          ai_tool_models: { proposal_studio: { provider: 'deepseek' }, tender_summary: { provider: 'deepseek' } }
        })}
        {...props()}
      />
    );
    for (const [id, label] of [
      ['proposal_studio', 'Proposal Studio'],
      ['gap_analysis', 'Compliance Gap Analyzer'],
      ['vault_extract', 'Firm Vault Card Extraction'],
      ['vault_ocr', 'Firm Vault Scan OCR']
    ] as const) {
      const row = screen.getByTestId('tool-route-' + id);
      const engine = within(row).getByLabelText(label + ' engine');
      expect(engine).toHaveValue('claude');
      expect(
        within(engine)
          .getAllByRole('option')
          .map(o => o.textContent)
      ).toEqual(['Anthropic Claude (not connected)']);
      expect(within(row).getByText('Needs a Claude key')).toBeInTheDocument();
    }
    const summaryRow = screen.getByTestId('tool-route-tender_summary');
    expect(within(summaryRow).queryByText('Needs a Claude key')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Reset public features to Auto' }));
    // The public feature went back to Auto; the firm-private ones are still Claude.
    expect(within(summaryRow).getByLabelText('Tender Summary & BidBrief engine')).toHaveValue('auto');
    expect(
      within(screen.getByTestId('tool-route-proposal_studio')).getByLabelText('Proposal Studio engine')
    ).toHaveValue('claude');
  });
  it('says the features stay idle until an AI is connected', () => {
    const { unmount } = render(
      <AiSettingsPanel storage={makeStorage({ ai_connections: connections() })} {...props()} />
    );
    expect(screen.getByTestId('ai-no-keys-note')).toHaveTextContent('No AI is connected yet');
    const headings = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent);
    expect(headings.indexOf('Connections')).toBeLessThan(headings.indexOf('Which AI each feature uses'));
    unmount();

    render(<AiSettingsPanel storage={makeStorage({ ai_connections: connections({ claude: {} }) })} {...props()} />);
    expect(screen.queryByTestId('ai-no-keys-note')).toBeNull();
  });

  it('shows which AI can read scanned documents', () => {
    const p = props();
    const { rerender } = render(<AiSettingsPanel storage={makeStorage()} {...p} />);
    expect(screen.getByTestId('gemini-vision-status')).toHaveTextContent('Ready');
    expect(screen.getByTestId('claude-vision-status')).toHaveTextContent('Not connected');

    rerender(
      <AiSettingsPanel
        storage={makeStorage({
          ai_connections: connections({ claude: {} }),
          claude_vision: { configured: false, available: false }
        })}
        {...p}
      />
    );
    expect(screen.getByTestId('claude-vision-status')).toHaveTextContent('choose Auto or Anthropic Claude');

    rerender(
      <AiSettingsPanel storage={makeStorage({ claude_vision: { configured: true, available: false } })} {...p} />
    );
    expect(screen.getByTestId('claude-vision-status')).toHaveTextContent('Cooling down');

    rerender(
      <AiSettingsPanel
        storage={makeStorage({ openai_vision: { configured: true, available: true, model: 'deepseek-flash' } })}
        {...p}
      />
    );
    expect(screen.getByTestId('openai-vision-status')).toHaveTextContent('Ready (deepseek-flash)');
  });

  it('renders all 10 feature rows, applies the recommended routing with backups and saves disabled features', async () => {
    const user = userEvent.setup();
    render(<AiSettingsPanel storage={makeStorage()} {...props()} />);
    for (const id of [
      'proposal_studio',
      'gap_analysis',
      'vault_extract',
      'vault_ocr',
      'auto_brief',
      'tender_summary',
      'keyword_assist',
      'tender_fit',
      'scraper_heal',
      'vision_ocr'
    ]) {
      expect(screen.getByTestId(`tool-route-${id}`)).toBeInTheDocument();
    }

    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (_url, init) =>
        jsonResponse({ success: true, toolModels: JSON.parse(String(init?.body)).toolModels })
      );
    expect(screen.getByRole('button', { name: 'Save feature choices' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Use recommended' }));
    expect(screen.getByLabelText('Proposal Studio model')).toHaveValue('claude-sonnet-5-5');
    expect(screen.getByTestId('tool-backup-tender_summary')).toHaveTextContent('Backup: DeepSeek Flash');
    expect(screen.getByTestId('tool-backup-vision_ocr')).toHaveTextContent('Backup: Claude Haiku');

    await user.click(screen.getByLabelText('Enable Background Tender Summary'));
    expect(screen.getByLabelText('Background Tender Summary model')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Save feature choices' }));
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(url).toBe('/api/ai/tool-models');
    const body = JSON.parse(String(init?.body)) as {
      toolModels: Record<string, { enabled?: boolean; provider?: string }>;
    };
    expect(body.toolModels.auto_brief.enabled).toBe(false);
    expect(body.toolModels.vision_ocr.provider).toBe('gemini');
  });

  it('saves the OpenAI-compatible base URL with its key', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({
        success: true,
        connection: connection('openai_compat', { ...CONNECTED, baseUrl: 'https://openrouter.ai/api/v1' })
      })
    );
    render(<AiSettingsPanel storage={makeStorage()} {...props()} />);
    const card = screen.getByTestId('ai-connection-openai_compat');
    await user.type(within(card).getByLabelText(/API key/), 'sk-or-1');
    await user.type(within(card).getByLabelText('Base URL'), 'https://openrouter.ai/api/v1/');
    await user.type(within(card).getByLabelText('Model'), 'deepseek/deepseek-v4-flash');
    await user.click(within(card).getByRole('button', { name: 'Save' }));
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toEqual({
      provider: 'openai_compat',
      model: 'deepseek/deepseek-v4-flash',
      apiKey: 'sk-or-1',
      baseUrl: 'https://openrouter.ai/api/v1'
    });
  });

  it('removes the duplicate Keyword Assist toggle, keeps the daily limit, and clears dirty state on revert', async () => {
    const user = userEvent.setup();
    const onDirtyChange = vi.fn();
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(jsonResponse({ success: true, budgets: makeStorage().ingest_budgets }));

    render(<AiSettingsPanel storage={makeStorage()} {...props()} onDirtyChange={onDirtyChange} />);
    const kw = screen.getByTestId('keyword-assist-settings');
    expect(within(kw).queryByRole('checkbox')).toBeNull();
    expect(
      within(kw).getByText(/Turn this feature on or off in Which AI each feature uses above/i)
    ).toBeInTheDocument();
    expect(within(kw).getByText('0 / 30')).toBeInTheDocument();

    const saveBtn = within(kw).getByRole('button', { name: 'Save keyword settings' });
    expect(saveBtn).toBeDisabled();

    const limitInput = within(kw).getByLabelText('Suggestions per day');
    await user.clear(limitInput);
    await user.type(limitInput, '45');
    expect(saveBtn).toBeEnabled();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Reverting back to the saved value clears dirty immediately.
    await user.clear(limitInput);
    await user.type(limitInput, '30');
    expect(saveBtn).toBeDisabled();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    await user.clear(limitInput);
    await user.type(limitInput, '45');
    await user.click(saveBtn);
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/system/ingest-budgets',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ keywordCallsPerDay: 45 })
      })
    );
  });
});
