import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/client/App.js';
import { StandaloneTenderDetail } from '../../src/client/components/inbox/StandaloneTenderDetail.js';
import { markLocalRestore, resetLocalRestore, restoredInThisTab } from '../../src/client/utils/restoreSignal.js';
import type { Tender } from '../../src/shared/types.js';

/*
  Follow-up F2: any tender can be opened by id on its own panel (Agency History links and
  command palette results), and other tabs offer a reload after a backup restore.
*/

let lastEventSource: MockEventSource | null = null;

class MockEventSource {
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  close = vi.fn();
  constructor() {
    lastEventSource = this;
  }
}

const inboxTender = {
  id: 't-1',
  reference_no: 'REF-001',
  title: 'Solar Power System',
  description: 'Supply of solar panels',
  portal_id: 'sppra',
  portal_name: 'Sindh PPRA',
  organization: 'WAPDA',
  closing_date: new Date(Date.now() + 10 * 86_400_000).toISOString(),
  pipeline_status: 'New Opportunity',
  is_bookmarked: 0,
  created_at: '2026-10-01T10:00:00Z',
  updated_at: '2026-10-01T10:00:00Z'
} as unknown as Tender;

// Long closed and passed: in neither the Inbox nor any list the app has loaded.
const passedTender = {
  ...inboxTender,
  id: 'old-9',
  reference_no: 'OLD-9',
  title: 'Archived Canal Lining Works',
  closing_date: '2025-01-15T09:00:00Z',
  pipeline_status: 'Passed'
} as unknown as Tender;

const json = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

function mockFetch() {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    if (url.startsWith('/api/tenders?search=')) return json([passedTender]);
    if (url.startsWith('/api/tenders?')) return json([inboxTender]);
    if (url === `/api/tenders/${passedTender.id}`) return json(passedTender);
    if (url === `/api/tenders/${inboxTender.id}`) return json(inboxTender);
    if (url.startsWith('/api/tenders/missing')) return json({ success: false, error: 'Tender not found' }, 404);
    if (url.startsWith('/api/tracks') && method === 'GET') return json([]);
    if (url.startsWith('/api/portals') && method === 'GET') return json([]);
    if (url.startsWith('/api/corrigenda')) return json([]);
    if (url.startsWith('/api/kpis')) {
      return json({
        totalTracked: 1,
        closingSoon: 0,
        inPipeline: 0,
        unackCorrigenda: 0,
        totalPortals: 0,
        onlinePortals: 0,
        hitlRequiredCount: 0
      });
    }
    if (url.startsWith('/api/system/network')) return json({ state: 'online', latencyMs: 20 });
    return json({ success: true });
  });
}

function renderStandalone(tenderId: string) {
  const props = {
    tenderId,
    corrigenda: [],
    onClose: vi.fn(),
    onOpenTender: vi.fn(),
    onShowInList: vi.fn(),
    onAcknowledgeCorrigendum: vi.fn(async () => {}),
    onSaveNotes: vi.fn(async () => {})
  };
  render(<StandaloneTenderDetail {...props} />);
  return props;
}

describe('StandaloneTenderDetail (F2a)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('loads a Passed tender by id and offers to show it in the Pipeline', async () => {
    const user = userEvent.setup();
    const fetchSpy = mockFetch();
    const props = renderStandalone(passedTender.id);

    const panel = await screen.findByTestId('standalone-tender-detail');
    expect(fetchSpy).toHaveBeenCalledWith(`/api/tenders/${passedTender.id}`, expect.anything());
    expect(screen.getByRole('dialog', { name: passedTender.title })).toBeInTheDocument();
    expect(within(panel).getAllByText(passedTender.title).length).toBeGreaterThan(0);

    await user.click(within(panel).getByRole('button', { name: /Show in Pipeline/ }));
    expect(props.onShowInList).toHaveBeenCalledWith(expect.objectContaining({ id: passedTender.id }));
  });

  it('offers the Inbox for an Inbox tender', async () => {
    mockFetch();
    renderStandalone(inboxTender.id);
    const panel = await screen.findByTestId('standalone-tender-detail');
    expect(within(panel).getByRole('button', { name: /Show in Inbox/ })).toBeInTheDocument();
  });

  it('says so when the tender cannot be loaded', async () => {
    const user = userEvent.setup();
    mockFetch();
    const props = renderStandalone('missing-1');
    expect(await screen.findByTestId('standalone-tender-error')).toHaveTextContent('Tender not found');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(props.onClose).toHaveBeenCalled();
  });
});

describe('App: open by id and restore notice (F2)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tt_section', 'inbox');
    vi.restoreAllMocks();
    vi.stubGlobal('EventSource', MockEventSource);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    resetLocalRestore();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens a command palette result that is not in the loaded Inbox on its own panel', async () => {
    const user = userEvent.setup();
    mockFetch();
    render(<App />);
    expect((await screen.findAllByText('Solar Power System')).length).toBeGreaterThan(0);

    await user.keyboard('{Control>}k{/Control}');
    const palette = await screen.findByRole('dialog', { name: 'Command palette' });
    await user.type(within(palette).getByRole('combobox'), 'OLD-9');
    const group = await screen.findByRole('group', { name: 'Tenders' });
    await user.click(within(group).getByRole('option', { name: /Archived Canal Lining Works/ }));

    const panel = await screen.findByTestId('standalone-tender-detail');
    expect(within(panel).getByRole('button', { name: /Show in Pipeline/ })).toBeInTheDocument();
    // The Inbox stays where it was underneath.
    expect(localStorage.getItem('tt_section')).toBe('inbox');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('standalone-tender-detail')).not.toBeInTheDocument());
  });

  it('offers a reload when the server reports a restore from another tab', async () => {
    const user = userEvent.setup();
    mockFetch();
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render(<App />);
    await screen.findAllByText('Solar Power System');

    act(() => {
      lastEventSource!.onmessage!({ data: JSON.stringify({ type: 'data_restored', status: { isScanning: false } }) });
    });
    const toast = await screen.findByTestId('toast');
    expect(toast).toHaveTextContent('Data restored from a backup');
    await user.click(within(toast).getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalled();
  });

  it('does not repeat the notice in the tab that ran the restore', async () => {
    mockFetch();
    render(<App />);
    await screen.findAllByText('Solar Power System');

    markLocalRestore();
    expect(restoredInThisTab()).toBe(true);
    act(() => {
      lastEventSource!.onmessage!({ data: JSON.stringify({ type: 'data_restored', status: { isScanning: false } }) });
    });
    // Give React a moment: no toast appears.
    await new Promise(r => setTimeout(r, 50));
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });

  it('forgets a local restore after a minute', () => {
    markLocalRestore(1_000);
    expect(restoredInThisTab(1_000 + 59_000)).toBe(true);
    expect(restoredInThisTab(1_000 + 61_000)).toBe(false);
  });
});
