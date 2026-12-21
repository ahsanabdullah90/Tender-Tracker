import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/client/App.js';
import { TodayScreen, type TodayScreenProps } from '../../src/client/components/TodayScreen.js';
import { AlertsNavProvider } from '../../src/client/components/alerts/AlertsContext.js';
import {
  closingWithinDays,
  describeVaultWarning,
  newMatchesSince,
  portalsNeedingAttention
} from '../../src/client/components/today/todayData.js';
import type { PortalHealth, Tender } from '../../src/shared/types.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();

function tender(id: string, overrides: Partial<Tender> = {}): Tender {
  return {
    id,
    canonical_id: id,
    reference_no: `REF-${id}`,
    title: `Tender ${id}`,
    organization: 'Works Department',
    portal_id: 'sppra',
    portal_name: 'Sindh PPRA',
    direct_url: 'https://example.invalid/t',
    secondary_sources: [],
    domain_tracks: [],
    matched_keywords: [],
    match_score: 50,
    publish_date: null,
    closing_date: new Date(NOW + 3 * DAY).toISOString(),
    closing_date_formatted: '',
    estimated_value: null,
    location: null,
    description: '',
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 0,
    created_at: new Date(NOW - 3 * DAY).toISOString(),
    updated_at: new Date(NOW - DAY).toISOString(),
    ...overrides
  };
}

function portal(id: string, overrides: Partial<PortalHealth> = {}): PortalHealth {
  return {
    portal_id: id,
    portal_name: `Portal ${id}`,
    category: 'Regulatory',
    tier: 'http',
    base_url: 'https://example.invalid',
    tenders_url: 'https://example.invalid/t',
    status: 'online',
    last_scan_at: null,
    last_items_found: 0,
    consecutive_zero_yields: 0,
    last_error_message: null,
    ...overrides
  };
}

const stats = {
  totalTracked: 72,
  closingSoon: 4,
  inPipeline: 12,
  unackCorrigenda: 1,
  totalPortals: 5,
  onlinePortals: 4,
  hitlRequiredCount: 1
};

function renderToday(overrides: Partial<TodayScreenProps> = {}, openAlerts = vi.fn()) {
  const props: TodayScreenProps = {
    stats,
    tenders: [],
    corrigenda: [],
    portals: [],
    vaultWarnings: [],
    vaultWarningCount: 0,
    onOpenTender: vi.fn(),
    onLaunchHitl: vi.fn(),
    onOpenPortals: vi.fn(),
    onOpenInbox: vi.fn(),
    onOpenVault: vi.fn(),
    ...overrides
  };
  render(
    <AlertsNavProvider pending={props.corrigenda} openAlerts={openAlerts}>
      <TodayScreen {...props} />
    </AlertsNavProvider>
  );
  return props;
}

describe('Today selectors (todayData)', () => {
  it('lists open tenders closing within 7 days, soonest first, and skips closed, far-off and finished ones', () => {
    const list = closingWithinDays(
      [
        tender('later', { closing_date: new Date(NOW + 6 * DAY).toISOString() }),
        tender('soon', { closing_date: new Date(NOW + 2 * HOUR).toISOString() }),
        tender('pipeline', { closing_date: new Date(NOW + DAY).toISOString(), pipeline_status: 'Preparing Bid' }),
        tender('closed', { closing_date: new Date(NOW - HOUR).toISOString() }),
        tender('far', { closing_date: new Date(NOW + 9 * DAY).toISOString() }),
        tender('submitted', { closing_date: new Date(NOW + DAY).toISOString(), pipeline_status: 'Submitted' }),
        tender('passed', { closing_date: new Date(NOW + DAY).toISOString(), pipeline_status: 'Passed' }),
        tender('undated', { closing_date: null })
      ],
      7,
      NOW
    );
    expect(list.map(t => t.id)).toEqual(['soon', 'pipeline', 'later']);
  });

  it('leaves Review-tab tenders out of the closing-soon list (CL-3)', () => {
    const soon = new Date(NOW + DAY).toISOString();
    const list = closingWithinDays(
      [
        tender('review', { closing_date: soon, fit_review: 1 }),
        tender('inbox', { closing_date: soon, fit_review: 0 }),
        tender('tracked-low-fit', { closing_date: soon, fit_review: 1, pipeline_status: 'Preparing Bid' })
      ],
      7,
      NOW
    );
    expect(list.map(t => t.id)).toEqual(['inbox', 'tracked-low-fit']);
  });

  it('lists Inbox tenders first seen in the last 24 hours, newest first', () => {
    const list = newMatchesSince(
      [
        tender('old', { created_at: new Date(NOW - 30 * HOUR).toISOString() }),
        tender('new1', { created_at: new Date(NOW - 5 * HOUR).toISOString() }),
        tender('new2', { created_at: new Date(NOW - HOUR).toISOString(), pipeline_status: 'Watching' }),
        tender('tracked', { created_at: new Date(NOW - HOUR).toISOString(), pipeline_status: 'Under Review' })
      ],
      24,
      NOW
    );
    expect(list.map(t => t.id)).toEqual(['new2', 'new1']);
  });

  it('splits portals into human verification and not responding', () => {
    const { hitl, offline } = portalsNeedingAttention([
      portal('ok'),
      portal('hitl', { status: 'hitl_required' }),
      portal('down', { status: 'error' }),
      portal('broken', { status: 'online', access_mode: 'offline_broken' })
    ]);
    expect(hitl.map(p => p.portal_id)).toEqual(['hitl']);
    expect(offline.map(p => p.portal_id)).toEqual(['down', 'broken']);
  });

  it('describes Firm Vault certificate warnings', () => {
    expect(describeVaultWarning({ id: 'a', title: 'NTN', is_expired: true })).toBe('Expired');
    expect(describeVaultWarning({ id: 'b', title: 'NTN', valid_until: null })).toBe('Expiring soon');
    expect(describeVaultWarning({ id: 'c', title: 'NTN', valid_until: '2027-01-12' })).toBe('Expires 12 Jan 2027');
  });
});

describe('TodayScreen', () => {
  it('shows the five KPI cards and opens Portals from the Portals online card', async () => {
    const user = userEvent.setup();
    const props = renderToday();
    const kpis = screen.getByRole('group', { name: 'Key figures' });
    expect(within(kpis).getByText('Total monitored')).toBeInTheDocument();
    expect(within(kpis).getByText('72')).toBeInTheDocument();
    expect(within(kpis).getByText('Closing within 3 days')).toBeInTheDocument();
    expect(within(kpis).getByText('In pipeline')).toBeInTheDocument();
    expect(within(kpis).getByText('Changes waiting in Alerts')).toBeInTheDocument();
    await user.click(within(kpis).getByRole('button', { name: /Portals online/ }));
    expect(props.onOpenPortals).toHaveBeenCalledTimes(1);
  });

  it('shows a clear empty state on every card when there is nothing to do', () => {
    renderToday();
    expect(screen.getByText(/Nothing you are following closes within 7 days/)).toBeInTheDocument();
    expect(screen.getByText(/No new matching tenders in the last 24 hours/)).toBeInTheDocument();
    expect(screen.getByText('No corrigenda or addenda waiting.')).toBeInTheDocument();
    expect(screen.getByText('All portals are responding.')).toBeInTheDocument();
    expect(screen.getByText(/No certificates expired or expiring within 30 days/)).toBeInTheDocument();
  });

  it('opens a closing tender and a new match through onOpenTender', async () => {
    const user = userEvent.setup();
    const props = renderToday({
      tenders: [
        tender('c1', { title: 'Road resurfacing', closing_date: new Date(NOW + DAY).toISOString() }),
        tender('n1', { title: 'Fresh solar tender', created_at: new Date(NOW - HOUR).toISOString() })
      ]
    });
    const closing = screen.getByTestId('today-closing');
    await user.click(within(closing).getByRole('button', { name: /Road resurfacing/ }));
    expect(props.onOpenTender).toHaveBeenCalledWith('c1');

    const fresh = screen.getByTestId('today-new-matches');
    await user.click(within(fresh).getByRole('button', { name: /Fresh solar tender/ }));
    expect(props.onOpenTender).toHaveBeenCalledWith('n1');
  });

  it('sends amendments to Alerts and opens the amended tender', async () => {
    const user = userEvent.setup();
    const openAlerts = vi.fn();
    const props = renderToday(
      {
        corrigenda: [
          {
            id: 'corr-1',
            tender_id: 't-9',
            tender_title: 'Water filtration plant',
            change_type: 'deadline_extension',
            previous_value: '01/12/2026',
            new_value: '15/12/2026',
            is_acknowledged: 0,
            detected_at: new Date(NOW).toISOString()
          }
        ]
      },
      openAlerts
    );
    const card = screen.getByTestId('today-amendments');
    expect(within(card).getByText(/01\/12\/2026 → 15\/12\/2026/)).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Open' }));
    expect(openAlerts).toHaveBeenCalledWith('t-9');
    await user.click(within(card).getByRole('button', { name: 'Water filtration plant' }));
    expect(props.onOpenTender).toHaveBeenCalledWith('t-9');
  });

  it('lists portals needing attention with a HITL launch action and a link to Portals', async () => {
    const user = userEvent.setup();
    const props = renderToday({
      portals: [portal('epads', { portal_name: 'EPADS', status: 'hitl_required' }), portal('kp', { status: 'error' })]
    });
    const card = screen.getByTestId('today-portals');
    expect(within(card).getByText('Needs human verification')).toBeInTheDocument();
    expect(within(card).getByText(/Not responding/)).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: /Launch browser/ }));
    expect(props.onLaunchHitl).toHaveBeenCalledWith('epads');
    await user.click(within(card).getByRole('button', { name: /Open Portals/ }));
    expect(props.onOpenPortals).toHaveBeenCalledTimes(1);
  });

  it('does not call never-checked portals responding (D6-2)', () => {
    renderToday({ portals: [portal('a'), portal('b')] });
    expect(screen.getByText('No portal has been checked yet.')).toBeInTheDocument();
    expect(screen.queryByText('All portals are responding.')).toBeNull();
    cleanup();
    renderToday({ portals: [portal('a', { last_scan_at: '2026-12-16T05:00:00Z' }), portal('b')] });
    expect(screen.getByText('All checked portals are responding. 1 not checked yet.')).toBeInTheDocument();
  });

  it('says all portals are responding only when every one has been checked', () => {
    renderToday({ portals: [portal('a', { last_scan_at: '2026-12-16T05:00:00Z' })] });
    expect(screen.getByText('All portals are responding.')).toBeInTheDocument();
  });

  it('tells the operator when the daily AI spend cap has paused AI features (F2-4)', () => {
    renderToday({ stats: { ...stats, aiSpend: { capUsd: 3, spentUsd: 3.12, capReached: true } } });
    const notice = screen.getByTestId('ai-spend-notice');
    expect(notice).toHaveTextContent('DeepSeek and Gemini are paused for today.');
    expect(notice).toHaveTextContent('Claude keeps working');
    expect(notice).toHaveTextContent('$3.00');
    cleanup();
    renderToday({ stats: { ...stats, aiSpend: { capUsd: 3, spentUsd: 1, capReached: false } } });
    expect(screen.queryByTestId('ai-spend-notice')).toBeNull();
  });

  it('lists Firm Vault certificate warnings', () => {
    renderToday({
      vaultWarnings: [{ id: 'w1', title: 'Tax certificate', is_expired: true }],
      vaultWarningCount: 1
    });
    const card = screen.getByTestId('today-vault');
    expect(within(card).getByText('Tax certificate')).toBeInTheDocument();
    expect(within(card).getByText('Expired')).toBeInTheDocument();
  });

  it('hides Registration renewals card when empty and shows expired/expiring items with link to Firm Vault', async () => {
    const user = userEvent.setup();
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/vault/expiry-warnings')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            warnings: [],
            expiredCount: 0,
            expiringSoonCount: 0
          })
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });
    renderToday();
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(screen.queryByTestId('today-vault-expiry')).toBeNull();
    cleanup();

    vi.mocked(global.fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/vault/expiry-warnings')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            warnings: [
              {
                companyId: 'c1',
                companyShortName: 'DNK',
                companyRole: 'own_primary',
                registrationId: 'r1',
                authorityLabel: 'PEC',
                regNo: 'PEC-101',
                validUntil: new Date(NOW - 2 * DAY).toISOString().slice(0, 10),
                daysLeft: -2,
                severity: 'expired'
              },
              {
                companyId: 'c2',
                companyShortName: 'Partner',
                companyRole: 'jv_partner',
                registrationId: 'r2',
                authorityLabel: 'PRA',
                regNo: 'PRA-202',
                validUntil: new Date(NOW + 12 * DAY).toISOString().slice(0, 10),
                daysLeft: 12,
                severity: 'expiring_soon'
              }
            ],
            expiredCount: 1,
            expiringSoonCount: 1
          })
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });

    const props = renderToday();
    const card = await screen.findByTestId('today-vault-expiry');
    expect(within(card).getByText('Registration renewals')).toBeInTheDocument();
    expect(within(card).getByText('1 expired · 1 expiring soon (next 60 days)')).toBeInTheDocument();
    expect(within(card).getByText('Expired 2 days ago')).toBeInTheDocument();
    expect(within(card).getByText('Expires in 12 days')).toBeInTheDocument();
    expect(within(card).getByText(/Partner · JV/)).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: /Open Firm Vault/ }));
    expect(props.onOpenVault).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('shows skeletons while loading and an error state with Retry', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = render(
      <TodayScreen
        stats={stats}
        tenders={[]}
        loadState="loading"
        corrigenda={[]}
        portals={[]}
        vaultWarnings={[]}
        vaultWarningCount={0}
        onOpenTender={vi.fn()}
        onLaunchHitl={vi.fn()}
        onOpenPortals={vi.fn()}
        onOpenInbox={vi.fn()}
        onOpenVault={vi.fn()}
      />
    );
    expect(screen.getByRole('status', { name: /Loading today/ })).toBeInTheDocument();
    rerender(
      <TodayScreen
        stats={stats}
        tenders={[]}
        loadState="error"
        loadError="Server unreachable."
        onRetry={onRetry}
        corrigenda={[]}
        portals={[]}
        vaultWarnings={[]}
        vaultWarningCount={0}
        onOpenTender={vi.fn()}
        onLaunchHitl={vi.fn()}
        onOpenPortals={vi.fn()}
        onOpenInbox={vi.fn()}
        onOpenVault={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('Today as the start page', () => {
  class MockEventSource {
    onmessage: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    close = vi.fn();
  }

  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.stubGlobal('EventSource', MockEventSource);
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (url.startsWith('/api/tenders/t-open')) return json(tender('t-open', { pipeline_status: 'Under Review' }));
      if (url.startsWith('/api/tenders')) {
        return json([tender('t-open', { title: 'Bridge repair', closing_date: new Date(NOW + DAY).toISOString() })]);
      }
      if (url.startsWith('/api/kpis')) return json(stats);
      if (url.startsWith('/api/vault/warnings')) return json({ expiringStatutoryCards: [] });
      if (url.startsWith('/api/system/network')) return json({ state: 'online', latencyMs: 20 });
      return json([]);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens Today for a new user and loads only open stages with summary fields and no Inbox filters', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Today', level: 1 })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('button', { name: /Today/ })).toHaveAttribute('aria-current', 'page');
    await screen.findByText('Bridge repair');
    const tenderCalls = vi
      .mocked(global.fetch)
      .mock.calls.map(c => String(c[0]))
      .filter(u => u.startsWith('/api/tenders?'));
    expect(tenderCalls.length).toBeGreaterThan(0);
    expect(tenderCalls.every(u => u.includes('fields=summary'))).toBe(true);
    expect(tenderCalls.every(u => u.includes('status=New+Opportunity'))).toBe(true);
    expect(tenderCalls.every(u => !u.includes('Submitted') && !u.includes('Passed'))).toBe(true);
    expect(
      tenderCalls.every(u => !u.includes('track=') && !u.includes('search=') && !u.includes('bookmarkedOnly='))
    ).toBe(true);
  });

  it('requests pipeline stages with summary fields when opening Pipeline', async () => {
    localStorage.setItem('tt_section', 'pipeline');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Pipeline' })).toBeInTheDocument();
    const tenderCalls = vi
      .mocked(global.fetch)
      .mock.calls.map(c => String(c[0]))
      .filter(u => u.startsWith('/api/tenders?'));
    expect(
      tenderCalls.some(u => u.includes('fields=summary') && u.includes('Submitted') && !u.includes('Watching'))
    ).toBe(true);
  });

  it("keeps a returning user's saved section", async () => {
    localStorage.setItem('tt_section', 'pipeline');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Pipeline' })).toBeInTheDocument();
  });

  it('opens a tender from Today in the screen that holds it', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: /Bridge repair/ }));
    await waitFor(() => expect(localStorage.getItem('tt_section')).toBe('pipeline'));
  });
});
