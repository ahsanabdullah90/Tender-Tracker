import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InboxScreen } from '../../src/client/components/InboxScreen.js';
import type { DomainTrack, Tender } from '../../src/shared/types.js';
import { activity, activityFetch } from './portal-health-fixtures.js';

vi.mock('../../src/client/components/inbox/pdfDocument.js', () => ({
  openPdf: () => ({ promise: new Promise(() => undefined), destroy: () => undefined }),
  isRenderCancelled: () => false
}));

const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

function tender(id: string, portal_id: string, extra: Partial<Tender> = {}): Tender {
  return {
    id,
    canonical_id: id,
    portal_id,
    portal_name: portal_id,
    reference_no: null,
    title: `Tender ${id}`,
    organization: 'Works Department',
    description: '',
    estimated_value: null,
    location: null,
    publish_date: inDays(-1),
    closing_date: inDays(10),
    closing_date_formatted: '',
    direct_url: 'https://example.com',
    secondary_sources: [],
    domain_tracks: ['Solar'],
    matched_keywords: [],
    match_score: 90,
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 0,
    created_at: inDays(-1),
    updated_at: inDays(-1),
    ...extra
  } as Tender;
}

const tracks: DomainTrack[] = [
  { id: 'Solar', name: 'Solar', positive_keywords: [], negative_keywords: [], is_active: 1 }
];

const portals = [
  activity('busy', 'healthy', 'Last new listing 2 days ago', { portal_name: 'Busy Board' }),
  activity('sppra', 'healthy', 'Last new listing yesterday', { portal_name: 'Sindh PPRA' }),
  activity('quiet', 'quiet', 'Quiet for 9 days (usually 2)', { portal_name: 'Quiet Fund' }),
  activity('idle', 'healthy', 'No listings yet', { portal_name: 'Idle Office' })
];

const tenders = [
  tender('b1', 'busy'),
  tender('b2', 'busy', { closing_date: inDays(3) }),
  tender('s1', 'sppra', { viewed: 1 }),
  tender('gone', 'deleted_portal', { title: 'Tender from a deleted portal' })
];

function renderInbox() {
  return render(
    <InboxScreen
      tenders={tenders}
      tracks={tracks}
      corrigenda={[]}
      selectedTrack="All"
      onSelectTrack={vi.fn()}
      searchQuery=""
      onSearchChange={vi.fn()}
      bookmarkedOnly={false}
      onToggleBookmarked={vi.fn()}
      corrigendumOnly={false}
      onToggleCorrigendum={vi.fn()}
      onStatusChange={vi.fn().mockResolvedValue(undefined)}
      onSaveNotes={vi.fn()}
      onToggleBookmark={vi.fn()}
      startOnDashboard
    />
  );
}

describe('Inbox home "By portal" tiles', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(activityFetch(portals)));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('switches to portal tiles (PPRA first, then attention, then open count) and remembers the choice', async () => {
    const user = userEvent.setup();
    const { unmount } = renderInbox();
    expect(screen.getByRole('button', { name: 'By keyword group' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'By portal' }));
    expect(screen.getByRole('button', { name: 'By portal' })).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('tt_inbox_group_by')).toBe('portal');

    await screen.findByText('Busy Board');
    const ids = screen.getAllByTestId('portal-tile').map(el => el.getAttribute('data-portal-id'));
    expect(ids).toEqual(['sppra', 'quiet', 'busy', '__removed_portals__']);
    expect(screen.getByText('Quiet for 9 days (usually 2)')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Busy Board: Healthy, Last new listing 2 days ago. 2 unread, 1 closing within 7 days, 2 open'
      })
    ).toBeInTheDocument();
    // The quiet portal has no open tenders but needs attention: shown, not clickable.
    expect(screen.queryByRole('button', { name: /^Quiet Fund/ })).toBeNull();
    const quietDot = within(screen.getAllByTestId('portal-tile')[1]).getByTestId('portal-health-dot');
    expect(quietDot).toHaveAttribute('data-tone', 'warn');

    // Idle (0 open, healthy) waits behind Show empty.
    expect(screen.queryByText('Idle Office')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show empty (1)' }));
    expect(screen.getByText('Idle Office')).toBeInTheDocument();

    unmount();
    renderInbox();
    expect(screen.getByRole('button', { name: 'By portal' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText('Busy Board')).toBeInTheDocument();
  });

  it('opens a portal tile as the list filtered to that portal, and Removed portals as its own list', async () => {
    const user = userEvent.setup();
    localStorage.setItem('tt_inbox_group_by', 'portal');
    renderInbox();
    await user.click(await screen.findByRole('button', { name: /^Busy Board:/ }));
    const list = screen.getByTestId('tender-list-pane');
    expect(within(list).getByText('Tender b1')).toBeInTheDocument();
    expect(within(list).getByText('Tender b2')).toBeInTheDocument();
    expect(within(list).queryByText('Tender s1')).toBeNull();
    expect(within(screen.getByTestId('category-back-bar')).getByRole('heading')).toHaveTextContent('Busy Board');

    await user.click(screen.getByRole('button', { name: 'All categories' }));
    await user.click(await screen.findByRole('button', { name: /^Removed portals:/ }));
    const removedList = screen.getByTestId('tender-list-pane');
    expect(within(removedList).getByText('Tender from a deleted portal')).toBeInTheDocument();
    expect(within(removedList).queryByText('Tender b1')).toBeNull();
    expect(within(screen.getByTestId('category-back-bar')).getByRole('heading')).toHaveTextContent('Removed portals');
  });

  it('offers "Retry all missing" under a portal tile with failed documents and sends only the portal id (DR-4)', async () => {
    const user = userEvent.setup();
    localStorage.setItem('tt_inbox_group_by', 'portal');
    const withFailures = portals.map(p =>
      p.portal_id === 'busy' ? { ...p, failedDocuments: 2, retryingDocuments: 1 } : p
    );
    const fetchMock = vi.fn(activityFetch(withFailures));
    vi.stubGlobal('fetch', fetchMock);
    renderInbox();
    const buttons = await screen.findAllByTestId('portal-retry-missing');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent('Retry all missing (3)');
    expect(buttons[0]).toHaveAccessibleName('Retry all missing documents for Busy Board');
    await user.click(buttons[0]);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tenders/retry-missing-documents',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ portalId: 'busy' }) })
    );
  });

  it('shows "Contact the Support Desk" under a portal tile with problems the app cannot fix (DR-6)', async () => {
    localStorage.setItem('tt_inbox_group_by', 'portal');
    const base = activityFetch(portals);
    const desk = {
      contact: 'Hira',
      problems: [{ portalId: 'busy', portalName: 'Busy Board', total: 1, items: [] }]
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/api/system/support-desk')
          ? ({ ok: true, status: 200, json: async () => desk } as Response)
          : base(input)
      )
    );
    renderInbox();
    const buttons = await screen.findAllByTestId('portal-support-desk');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Contact the Support Desk about Busy Board: copy the details');
  });
});
