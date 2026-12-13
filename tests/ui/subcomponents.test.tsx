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
import { AiProcessingWindowsSection } from '../../src/client/components/sources/AiProcessingWindowsSection.js';
import { AiUsageSection } from '../../src/client/components/sources/AiUsageSection.js';
import { IngestBudgetsSection } from '../../src/client/components/sources/IngestBudgetsSection.js';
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
    closingSoonCount: 0,
    closingSoonOnly: false,
    onToggleClosingSoon: vi.fn(),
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

  it('clears dirty state when reverting IngestBudgetsSection, AiProcessingWindowsSection, and AiUsageSection edits', async () => {
    const user = userEvent.setup();
    const budgetsDirty = vi.fn();
    const { rerender: rerenderBudgets } = render(
      <IngestBudgetsSection
        budgets={undefined}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
        onDirtyChange={budgetsDirty}
      />
    );
    expect(screen.getByRole('button', { name: 'Save budgets' })).toBeDisabled();
    expect(budgetsDirty).not.toHaveBeenCalledWith(true);

    const baseBudgets = makeStorage({
      ingest_budgets: {
        upfrontTimeBudgetSec: 300,
        maxFileMb: 25,
        visionCallsPerScan: 20,
        visionCallsPerDay: 100,
        dailyVisionUsed: 2,
        aiTextCallsPerDay: 150,
        dailyAiTextUsed: 5,
        dailySpendCapUsd: 2.5,
        dailySpendUsd: 0.1,
        offPeakBatchOnly: false,
        isOffPeakNow: false,
        autoPrepareOnTrack: false,
        processingWindowMode: 'always',
        processingWindows: [],
        isProcessingWindowOpen: true,
        nextProcessingWindowLabel: null
      }
    }).ingest_budgets!;

    rerenderBudgets(
      <IngestBudgetsSection
        budgets={baseBudgets}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
        onDirtyChange={budgetsDirty}
      />
    );
    const saveBudgetsBtn = screen.getByRole('button', { name: 'Save budgets' });
    expect(saveBudgetsBtn).toBeDisabled();
    const maxFileInput = screen.getByLabelText('Max file size (MB)');
    await user.clear(maxFileInput);
    await user.type(maxFileInput, '40');
    expect(saveBudgetsBtn).toBeEnabled();
    expect(budgetsDirty).toHaveBeenLastCalledWith(true);

    await user.clear(maxFileInput);
    await user.type(maxFileInput, '25');
    expect(saveBudgetsBtn).toBeDisabled();
    expect(budgetsDirty).toHaveBeenLastCalledWith(false);

    const windowsDirty = vi.fn();
    render(
      <AiProcessingWindowsSection
        budgets={baseBudgets}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
        onDirtyChange={windowsDirty}
      />
    );
    expect(
      screen.getByText(
        /Under DeepSeek 50% off-peak, the fit check runs any time on Claude and only its DeepSeek calls wait for off-peak hours/i
      )
    ).toBeInTheDocument();
    const saveWindowsBtn = screen.getByRole('button', { name: 'Save processing windows' });
    expect(saveWindowsBtn).toBeDisabled();

    await user.click(screen.getByLabelText(/Custom PKT schedule/i));
    expect(saveWindowsBtn).toBeEnabled();
    expect(windowsDirty).toHaveBeenLastCalledWith(true);

    await user.click(screen.getByLabelText(/Run anytime \(24\/7\)/i));
    expect(saveWindowsBtn).toBeDisabled();
    expect(windowsDirty).toHaveBeenLastCalledWith(false);

    const usageDirty = vi.fn();
    render(
      <AiUsageSection
        usage={undefined}
        budgets={baseBudgets}
        onMessage={vi.fn()}
        onReload={vi.fn().mockResolvedValue(undefined)}
        onDirtyChange={usageDirty}
      />
    );
    const saveUsageBtn = screen.getByRole('button', { name: 'Save spend & automation' });
    expect(saveUsageBtn).toBeDisabled();

    const autoPrepareCheckbox = screen.getByLabelText(/Auto-prepare bid workspace/i);
    await user.click(autoPrepareCheckbox);
    expect(saveUsageBtn).toBeEnabled();
    expect(usageDirty).toHaveBeenLastCalledWith(true);

    await user.click(autoPrepareCheckbox);
    expect(saveUsageBtn).toBeDisabled();
    expect(usageDirty).toHaveBeenLastCalledWith(false);
  });
});
