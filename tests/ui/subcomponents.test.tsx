import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Tender } from '../../src/shared/types.js';
import { getPktDateKey } from '../../src/shared/pktDate.js';
import {
  InboxFilterBar,
  type InboxFilterBarProps,
  type PortalSummaryItem
} from '../../src/client/components/inbox/InboxFilterBar.js';
import {
  DeadlineRunway,
  buildRunwayDays,
  countRunwayTenders
} from '../../src/client/components/inbox/DeadlineRunway.js';
import { AiSettingsPanel } from '../../src/client/components/sources/AiSettingsPanel.js';
import { AlertsExportPanel } from '../../src/client/components/sources/AlertsExportPanel.js';
import type { StorageSummary } from '../../src/client/components/sources/shared.js';

function makeTender(overrides: Partial<Tender> = {}): Tender {
  return {
    id: 'tender-ui-1',
    canonical_id: 'tender-ui-1',
    reference_no: 'REF-001',
    title: 'Sample RFP Notice',
    organization: 'Federal Authority',
    portal_id: 'epms_ppra',
    portal_name: 'PPRA EPMS',
    direct_url: 'https://epms.ppra.gov.pk/t/1',
    secondary_sources: [],
    domain_tracks: ['IT'],
    matched_keywords: ['software'],
    match_score: 70,
    semantic_score: 0.7,
    publish_date: null,
    closing_date: new Date(Date.now() + 2 * 86400000).toISOString(),
    closing_date_formatted: '2 days remaining',
    result_expected_date: null,
    estimated_value: null,
    location: 'Islamabad',
    description: '',
    cached_dossiers: [],
    attachment_urls: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 0,
    passed_at: null,
    slimmed_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides
  };
}

function makeStorage(overrides: Partial<StorageSummary> = {}): StorageSummary {
  return {
    total_bytes: 1024,
    passed_bytes: 0,
    passed_tenders: 0,
    tenders_with_documents: 1,
    ai_configured: true,
    ai_masked_key: 'AIza••••1234',
    text_ai_configured: true,
    text_ai_masked_key: 'sk-••••9999',
    text_ai_base_url: 'https://api.deepseek.com/v1',
    text_ai_model: 'deepseek-chat',
    ingest_budgets: {
      upfrontTimeBudgetSec: 300,
      maxFileMb: 25,
      visionCallsPerScan: 20,
      visionCallsPerDay: 100,
      dailyVisionUsed: 0,
      aiTextCallsPerDay: 150,
      dailyAiTextUsed: 0
    },
    digest: {
      settings: {
        enabled: false,
        webhookUrl: 'https://hooks.slack.com/services/INITIAL',
        withinHours: 48,
        lastSentDatePkt: null
      },
      summary: {
        closingSoonCount: 2,
        unacknowledgedCorrigendaCount: 1,
        newMatchesLast24hCount: 3
      }
    },
    ...overrides
  };
}

function filterBarProps(overrides: Partial<InboxFilterBarProps> = {}): InboxFilterBarProps {
  return {
    portalSummary: [],
    selectedPortalId: 'All',
    onSelectPortal: vi.fn(),
    tracks: [],
    selectedTrack: 'All',
    onSelectTrack: vi.fn(),
    urgent48hCount: 0,
    urgent48hOnly: false,
    onToggleUrgent48h: vi.fn(),
    watchingCount: 0,
    watchingOnly: false,
    onToggleWatching: vi.fn(),
    unreadCount: 0,
    unreadOnly: false,
    onToggleUnread: vi.fn(),
    bookmarkedOnly: false,
    onToggleBookmarked: vi.fn(),
    corrigendumOnly: false,
    onToggleCorrigendum: vi.fn(),
    selectedRunwayDate: null,
    onClearRunwayDate: vi.fn(),
    searchQuery: '',
    onClearSearch: vi.fn(),
    filtering: false,
    onClearAll: vi.fn(),
    sortBy: 'urgency',
    onSortChange: vi.fn(),
    showClosedTenders: false,
    onToggleShowClosed: vi.fn(),
    hiddenClosedCount: 0,
    ...overrides
  };
}

describe('Inbox & Sources Subcomponents (AUD-068)', () => {
  it('lists every portal with its count in the Inbox portal menu and selects one', async () => {
    const user = userEvent.setup();
    const onSelectPortal = vi.fn();
    const summary: PortalSummaryItem[] = Array.from({ length: 7 }, (_, i) => ({
      portal_id: `portal_${i + 1}`,
      portal_name: `Portal ${i + 1}`,
      total_count: 10 - i,
      unread_count: 0
    }));

    render(<InboxFilterBar {...filterBarProps({ portalSummary: summary, onSelectPortal })} />);

    const trigger = screen.getByRole('button', { name: /^Portal:\s*All portals\s*\d+\s*tenders$/ });
    expect(trigger).toHaveTextContent('49');
    await user.click(trigger);
    const menu = screen.getByRole('dialog', { name: 'Choose portal' });
    expect(within(menu).getByRole('button', { name: /All portals\s*\(49\)/ })).toBeInTheDocument();
    await user.click(within(menu).getByRole('button', { name: /Portal 7\s*\(4\)/ }));
    expect(onSelectPortal).toHaveBeenCalledWith('portal_7');
  });

  it('allows selecting and clearing a date bucket in DeadlineRunway', async () => {
    const user = userEvent.setup();
    const onSelectDate = vi.fn();
    const tomorrowIso = new Date(Date.now() + 24 * 3600000).toISOString();
    const tomorrowPkt = getPktDateKey(tomorrowIso);

    const { rerender } = render(
      <DeadlineRunway
        tenders={[makeTender({ closing_date: tomorrowIso })]}
        selectedDate={null}
        onSelectDate={onSelectDate}
      />
    );

    expect(screen.getByText(/1 active deadlines/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Tomorrow/i }));
    expect(onSelectDate).toHaveBeenCalledWith(tomorrowPkt);

    rerender(
      <DeadlineRunway
        tenders={[makeTender({ closing_date: tomorrowIso })]}
        selectedDate={tomorrowPkt}
        onSelectDate={onSelectDate}
      />
    );
    await user.click(screen.getByRole('button', { name: /Clear runway filter/i }));
    expect(onSelectDate).toHaveBeenCalledWith(null);
  });

  it('labels every runway day with a weekday and day number so cells stay distinct', () => {
    const tenders = [makeTender({ closing_date: new Date(Date.now() + 5 * 86400000).toISOString() })];
    render(<DeadlineRunway tenders={tenders} selectedDate={null} onSelectDate={vi.fn()} />);
    const region = screen.getByRole('region', { name: 'Closing dates, next 15 days' });
    const days = within(region).getAllByRole('button', { name: /closing$/ });
    expect(days).toHaveLength(15);
    expect(days[0]).toHaveAccessibleName('Today: 0 closing');
    expect(days[1]).toHaveAccessibleName('Tomorrow: 0 closing');
    expect(days.filter(d => (d.getAttribute('aria-label') ?? '').endsWith(': 1 closing'))).toHaveLength(1);
    expect(buildRunwayDays(tenders).every(d => d.dayNum !== '')).toBe(true);
    expect(countRunwayTenders(tenders)).toBe(1);
  });

  it('preserves dirty Text AI edits in AiSettingsPanel when storage prop reloads', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <AiSettingsPanel
        storage={makeStorage()}
        onStorageChange={vi.fn()}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const modelInput = screen.getByDisplayValue('deepseek-chat');
    await user.clear(modelInput);
    await user.type(modelInput, 'deepseek-reasoner');

    rerender(
      <AiSettingsPanel
        storage={makeStorage({ text_ai_model: 'server-reset-model' })}
        onStorageChange={vi.fn()}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(modelInput).toHaveValue('deepseek-reasoner');
  });

  it('shows the Claude Vision fallback state in the Vision OCR card (Upgrade 5.3)', () => {
    const props = { onStorageChange: vi.fn(), onMessage: vi.fn(), onReload: vi.fn().mockResolvedValue(undefined) };
    const { rerender } = render(<AiSettingsPanel storage={makeStorage()} {...props} />);
    expect(screen.getByTestId('claude-vision-status')).toHaveTextContent('Off (add a key in the Anthropic Claude card');

    rerender(
      <AiSettingsPanel
        storage={makeStorage({ ai_configured: false, claude_vision: { configured: true, available: true } })}
        {...props}
      />
    );
    expect(screen.getByTestId('claude-vision-status')).toHaveTextContent('Active: reads scans in place of Gemini');

    rerender(
      <AiSettingsPanel
        storage={makeStorage({ ai_configured: true, claude_vision: { configured: true, available: true } })}
        {...props}
      />
    );
    expect(screen.getByTestId('claude-vision-status')).toHaveTextContent('when Gemini is cooling down');

    rerender(
      <AiSettingsPanel storage={makeStorage({ claude_vision: { configured: true, available: false } })} {...props} />
    );
    expect(screen.getByTestId('claude-vision-status')).toHaveTextContent('Cooling down');
  });

  it('shows a separate Anthropic Claude key card and offers Claude as an engine for firm-private tools', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ configured: true, maskedKey: 'sk-ant…4321', model: 'claude-sonnet-5-5', keySource: 'own' })
    } as Response);
    const onStorageChange = vi.fn();
    render(
      <AiSettingsPanel
        storage={makeStorage({ text_ai_configured: true })}
        onStorageChange={onStorageChange}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText('Anthropic Claude')).toBeInTheDocument();
    expect(screen.getByTestId('claude-key-status')).toHaveTextContent('Not configured');
    const keyInput = screen.getByLabelText('Claude API key');
    expect(keyInput).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Claude model')).toHaveValue('claude-sonnet-5-5');

    await user.type(keyInput, 'sk-ant-new-key-4321');
    await user.click(screen.getByRole('button', { name: 'Save Claude' }));
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/ai/anthropic-config',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ model: 'claude-sonnet-5-5', apiKey: 'sk-ant-new-key-4321' })
      })
    );
    expect(onStorageChange).toHaveBeenCalled();

    // The Engine choice sits on the row itself, without opening Advanced.
    const proposalRow = screen.getByTestId('tool-route-proposal_studio');
    const engine = within(proposalRow).getByLabelText('Proposal Studio provider');
    expect(within(engine).getByRole('option', { name: /Anthropic Claude/ })).toBeInTheDocument();
    expect(within(engine).queryByRole('option', { name: 'Gemini only' })).toBeNull();
    fetchSpy.mockRestore();
  });

  it('clears a DeepSeek model when a feature is switched to Claude, and says why Claude Vision is off', async () => {
    const user = userEvent.setup();
    render(
      <AiSettingsPanel
        storage={makeStorage({
          text_ai_configured: true,
          anthropic_configured: true,
          anthropic_model: 'claude-sonnet-5-5',
          claude_vision: { configured: false, available: false },
          text_ai_tool_models: { proposal_studio: { model: 'deepseek-v4-pro' } }
        })}
        onStorageChange={vi.fn()}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(screen.getByTestId('claude-vision-status')).toHaveTextContent('set Engine for Scanned Document Vision OCR');

    const proposalRow = screen.getByTestId('tool-route-proposal_studio');
    const modelInput = within(proposalRow).getByLabelText('Proposal Studio model');
    expect(modelInput).toHaveValue('deepseek-v4-pro');
    await user.selectOptions(within(proposalRow).getByLabelText('Proposal Studio provider'), 'claude');
    expect(modelInput).toHaveValue('');
    expect(modelInput).toHaveAttribute('placeholder', 'Default (claude-sonnet-5-5)');
    await user.click(within(proposalRow).getByRole('button', { name: 'Advanced' }));
    expect(within(proposalRow).queryByLabelText('Proposal Studio protocol')).toBeNull();
  });

  it('says the features stay idle until any AI key is saved, and lists the key cards before the feature table', () => {
    const { unmount } = render(
      <AiSettingsPanel
        storage={makeStorage({ ai_configured: false, text_ai_configured: false })}
        onStorageChange={vi.fn()}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(screen.getByTestId('ai-no-keys-note')).toHaveTextContent('No AI key is saved yet');
    const headings = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent);
    expect(headings.indexOf('Google Gemini (scanned documents and keyword suggestions)')).toBeLessThan(
      headings.indexOf('Which AI each feature uses')
    );
    unmount();

    render(
      <AiSettingsPanel
        storage={makeStorage({ ai_configured: false, text_ai_configured: false, anthropic_configured: true })}
        onStorageChange={vi.fn()}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(screen.queryByTestId('ai-no-keys-note')).toBeNull();
  });

  it('renders all 10 per-feature AI rows and persists disabled features', async () => {
    const user = userEvent.setup();
    render(
      <AiSettingsPanel
        storage={makeStorage({ text_ai_model: 'deepseek-chat' })}
        onStorageChange={vi.fn()}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByTestId('tool-route-proposal_studio')).toBeInTheDocument();
    expect(screen.getByTestId('tool-route-gap_analysis')).toBeInTheDocument();
    expect(screen.getByTestId('tool-route-vault_extract')).toBeInTheDocument();
    expect(screen.getByTestId('tool-route-vault_ocr')).toBeInTheDocument();
    expect(screen.getByTestId('tool-route-auto_brief')).toBeInTheDocument();
    expect(screen.getByTestId('tool-route-tender_summary')).toBeInTheDocument();
    expect(screen.getByTestId('tool-route-keyword_assist')).toBeInTheDocument();
    expect(screen.getByTestId('tool-route-worth_a_look')).toBeInTheDocument();
    expect(screen.getByTestId('tool-route-scraper_heal')).toBeInTheDocument();
    expect(screen.getByTestId('tool-route-vision_ocr')).toBeInTheDocument();

    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        configured: true,
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-flash',
        toolModels: {
          proposal_studio: { model: 'deepseek-v4-pro', fallbackModel: 'deepseek-flash' },
          gap_analysis: { model: 'deepseek-v4-pro', fallbackModel: 'deepseek-flash' },
          auto_brief: { model: 'deepseek-flash', provider: 'text_ai' },
          vault_ocr: { model: 'deepseek-flash', provider: 'text_ai' },
          vision_ocr: { model: 'deepseek-flash', provider: 'text_ai' }
        }
      })
    } as Response);

    await user.click(screen.getByRole('button', { name: 'Use recommended DeepSeek models' }));
    expect(screen.getByLabelText('Proposal Studio model')).toHaveValue('deepseek-v4-pro');
    expect(screen.getByLabelText('Compliance Gap Analyzer model')).toHaveValue('deepseek-v4-pro');
    expect(screen.getByLabelText('Firm Vault Card Extraction model')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('Auto-Brief Inbox Documents model')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('Firm Vault Scan OCR model')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('Tender Summary & BidBrief model')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('AI Keyword Suggestions model')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('Daily Worth-a-Look Triage model')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('Scraper Self-Healing model')).toHaveValue('deepseek-flash');
    expect(screen.getByLabelText('Scanned Document Vision OCR model')).toHaveValue('deepseek-flash');
    expect(fetchMock).toHaveBeenCalledWith('/api/ai/text-config', expect.objectContaining({ method: 'POST' }));

    // Toggling a feature Off disables its model input and persists enabled: false on save
    await user.click(screen.getByLabelText('Enable Auto-Brief Inbox Documents'));
    expect(screen.getByLabelText('Auto-Brief Inbox Documents model')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Save feature choices' }));
    const lastCall = fetchMock.mock.calls.at(-1);
    const savedBody = JSON.parse(String(lastCall?.[1]?.body)) as {
      toolModels: Record<string, { enabled?: boolean }>;
    };
    expect(savedBody.toolModels.auto_brief.enabled).toBe(false);
  });

  it('renders AiProcessingWindowsSection and AiUsageSection in AiSettingsPanel and saves schedules & spend cap', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, budgets: {} })
    } as Response);

    render(
      <AiSettingsPanel
        storage={makeStorage({
          ingest_budgets: {
            upfrontTimeBudgetSec: 300,
            maxFileMb: 25,
            visionCallsPerScan: 20,
            visionCallsPerDay: 100,
            dailyVisionUsed: 2,
            aiTextCallsPerDay: 150,
            dailyAiTextUsed: 5,
            dailySpendCapUsd: 2.5,
            dailySpendUsd: 0.1234,
            offPeakBatchOnly: false,
            isOffPeakNow: true,
            autoPrepareOnTrack: false,
            processingWindowMode: 'always',
            processingWindows: [],
            isProcessingWindowOpen: true,
            nextProcessingWindowLabel: null
          },
          ai_usage: {
            pktDate: '2026-12-07',
            days: 30,
            today: {
              calls: 5,
              promptTokens: 20_000,
              cacheHitTokens: 15_000,
              cacheMissTokens: 5_000,
              completionTokens: 2_000,
              cacheHitRatePct: 75,
              estimatedCostUsd: 0.1234
            },
            period: {
              calls: 25,
              promptTokens: 100_000,
              cacheHitTokens: 70_000,
              cacheMissTokens: 30_000,
              completionTokens: 10_000,
              cacheHitRatePct: 70,
              estimatedCostUsd: 0.5678
            },
            byTool: [
              {
                toolId: 'proposal_studio',
                calls: 10,
                promptTokens: 60_000,
                cacheHitTokens: 45_000,
                completionTokens: 6_000,
                estimatedCostUsd: 0.41
              }
            ],
            byModel: []
          }
        })}
        onStorageChange={vi.fn()}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const windowsSection = screen.getByTestId('ai-processing-windows');
    expect(within(windowsSection).getByText(/DeepSeek Off-Peak active/i)).toBeInTheDocument();
    await user.click(within(windowsSection).getByLabelText(/Custom PKT schedule/i));
    expect(within(windowsSection).getByTestId('custom-ai-window-0')).toBeInTheDocument();
    await user.click(within(windowsSection).getByRole('button', { name: 'Save processing windows' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/system/ingest-budgets',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"processingWindowMode":"custom"')
      })
    );

    const usageSection = screen.getByTestId('ai-usage-section');
    expect(within(usageSection).getByText('$0.1234')).toBeInTheDocument();
    expect(within(usageSection).getByText('75.0%')).toBeInTheDocument();

    const capInput = within(usageSection).getByLabelText(/Daily spend cap/i);
    await user.clear(capInput);
    await user.type(capInput, '5');
    await user.click(within(usageSection).getByLabelText(/Auto-prepare bid workspace/i));
    await user.click(within(usageSection).getByRole('button', { name: 'Save spend & automation' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/system/ingest-budgets',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          dailySpendCapUsd: 5,
          autoPrepareOnTrack: true
        })
      })
    );
  });

  it('preserves dirty webhook edits in AlertsExportPanel when storage prop reloads', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <AlertsExportPanel storage={makeStorage()} onMessage={vi.fn()} onReload={vi.fn().mockResolvedValue(undefined)} />
    );

    const webhookInput = screen.getByDisplayValue('https://hooks.slack.com/services/INITIAL');
    await user.clear(webhookInput);
    await user.type(webhookInput, 'https://hooks.slack.com/services/EDITED');

    rerender(
      <AlertsExportPanel
        storage={makeStorage({
          digest: {
            settings: {
              enabled: true,
              webhookUrl: 'https://hooks.slack.com/services/OVERWRITE',
              withinHours: 24,
              lastSentDatePkt: null
            },
            summary: { closingSoonCount: 1, unacknowledgedCorrigendaCount: 0, newMatchesLast24hCount: 0 }
          }
        })}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(webhookInput).toHaveValue('https://hooks.slack.com/services/EDITED');
  });
});
