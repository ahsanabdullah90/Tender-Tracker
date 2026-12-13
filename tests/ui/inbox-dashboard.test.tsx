import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InboxScreen } from '../../src/client/components/InboxScreen.js';
import type { DomainTrack, Tender } from '../../src/shared/types.js';

vi.mock('../../src/client/components/inbox/pdfDocument.js', () => ({
  openPdf: () => ({ promise: new Promise(() => undefined), destroy: () => undefined }),
  isRenderCancelled: () => false
}));

const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

function tender(id: string, extra: Partial<Tender> = {}): Tender {
  return {
    id,
    canonical_id: id,
    portal_id: 'ppra',
    portal_name: 'PPRA',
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

const tracks: DomainTrack[] = ['Solar', 'IT'].map(name => ({
  id: name,
  name,
  positive_keywords: [],
  negative_keywords: [],
  is_active: 1
}));

function renderInbox(overrides: Partial<React.ComponentProps<typeof InboxScreen>> = {}) {
  const props = {
    tenders: [tender('a', { closing_date: inDays(3) }), tender('b', { domain_tracks: [], viewed: 1 })],
    tracks,
    corrigenda: [],
    selectedTrack: 'All',
    onSelectTrack: vi.fn(),
    searchQuery: '',
    onSearchChange: vi.fn(),
    bookmarkedOnly: false,
    onToggleBookmarked: vi.fn(),
    corrigendumOnly: false,
    onToggleCorrigendum: vi.fn(),
    onStatusChange: vi.fn().mockResolvedValue(undefined),
    onSaveNotes: vi.fn(),
    onToggleBookmark: vi.fn(),
    startOnDashboard: true,
    ...overrides
  };
  return { props, ...render(<InboxScreen {...props} />) };
}

describe('Inbox home (Top picks + categories)', () => {
  beforeEach(() => localStorage.clear());

  it('opens on the dashboard with labelled category tiles, hiding empty groups', async () => {
    const user = userEvent.setup();
    const { props } = renderInbox();
    expect(screen.getByTestId('inbox-dashboard')).toBeInTheDocument();
    expect(screen.queryByTestId('tender-list-pane')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Solar: 1 unread, 1 closing within 7 days, 1 open' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Other: 0 unread, 0 closing within 7 days, 1 open' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^IT:/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show empty (1)' }));
    expect(screen.getByRole('button', { name: /^IT:/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Solar:/ }));
    expect(props.onSelectTrack).toHaveBeenCalledWith('Solar');
  });

  it('opens a top pick in the list, then logs a Track as a top pick', async () => {
    const user = userEvent.setup();
    const { props } = renderInbox();
    const picks = screen.getByRole('region', { name: 'Top picks' });
    await user.click(within(picks).getByRole('button', { name: /^Tender a/ }));
    expect(screen.getByTestId('tender-list-pane')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Track/ }));
    expect(props.onStatusChange).toHaveBeenCalledWith(
      'a',
      'Under Review',
      expect.objectContaining({ source: 'top_picks', was_top_pick: true })
    );
    // "All categories" returns to the dashboard.
    await user.click(screen.getByRole('button', { name: 'All categories' }));
    expect(screen.getByTestId('inbox-dashboard')).toBeInTheDocument();
  });

  it('shows the Other category and Pass all seen for its read tenders', async () => {
    const user = userEvent.setup();
    const { props } = renderInbox();
    await user.click(screen.getByRole('button', { name: /^Other:/ }));
    expect(screen.getByRole('heading', { name: 'Other' })).toBeInTheDocument();
    expect(screen.getAllByText('Tender b').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Pass all seen (1)' }));
    await user.click(screen.getByRole('button', { name: 'Move to Passed' }));
    expect(props.onStatusChange).toHaveBeenCalledWith('b', 'Passed', { source: 'bulk' });
  });

  it('remembers "All tenders" as where the Inbox opens', async () => {
    const user = userEvent.setup();
    const first = renderInbox();
    await user.click(screen.getByRole('button', { name: /All tenders/ }));
    expect(screen.getByTestId('tender-list-pane')).toBeInTheDocument();
    first.unmount();
    renderInbox();
    expect(screen.queryByTestId('inbox-dashboard')).not.toBeInTheDocument();
  });

  it('renders AI fit and AI rescue chips with accent styling on Top pick cards', () => {
    renderInbox({
      tenders: [tender('rescued', { fit_score: 82, fit_rescued: 1, match_score: 0, closing_date: inDays(10) })]
    });
    const picks = screen.getByRole('region', { name: 'Top picks' });
    const card = within(picks).getByRole('button', { name: /^Tender rescued/ });
    const fitChip = within(card).getByText('AI fit 82');
    const rescueChip = within(card).getByText('AI rescue');
    expect(fitChip).toHaveClass('bg-accent-soft', 'text-accent');
    expect(rescueChip).toHaveClass('bg-accent-soft', 'text-accent');
  });

  it('shows how the Top picks are ranked: decisions and confidence, or when learning starts', () => {
    const base = {
      enabled: true,
      minSamples: 10,
      totalDecisions: 54,
      confidence: 0.724
    } as unknown as NonNullable<React.ComponentProps<typeof InboxScreen>['priorityModel']>;
    const active = renderInbox({ priorityModel: { ...base, active: true } });
    expect(screen.getByText('Ranked from your 54 decisions · confidence 72%')).toBeInTheDocument();
    active.unmount();

    const waiting = renderInbox({ priorityModel: { ...base, active: false, totalDecisions: 4 } });
    expect(screen.getByText('Learning starts after 10 decisions (4 so far)')).toBeInTheDocument();
    waiting.unmount();

    renderInbox({ priorityModel: { ...base, enabled: false, active: false } });
    expect(screen.queryByText(/Ranked from your/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Learning starts/)).not.toBeInTheDocument();
  });

  it('dismisses a top pick as read so the next pick takes its place while keeping it in Inbox', async () => {
    const user = userEvent.setup();
    const nineTenders = Array.from({ length: 9 }, (_, i) =>
      tender(`t${i + 1}`, { match_score: 99 - i, closing_date: inDays(10) })
    );
    const onMarkViewed = vi.fn();
    const { props } = renderInbox({ tenders: nineTenders, onMarkViewed });

    const picks = screen.getByRole('region', { name: 'Top picks' });
    expect(within(picks).getByRole('button', { name: /^Tender t1(?!\d)/ })).toBeInTheDocument();
    expect(within(picks).queryByRole('button', { name: /^Tender t9(?!\d)/ })).not.toBeInTheDocument();

    await user.click(within(picks).getByRole('button', { name: 'Dismiss Tender t1 from Top picks' }));

    expect(onMarkViewed).toHaveBeenCalledWith('t1');
    expect(props.onStatusChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('inbox-dashboard')).toBeInTheDocument();
    expect(screen.queryByTestId('tender-list-pane')).not.toBeInTheDocument();
    expect(within(picks).queryByRole('button', { name: /^Tender t1(?!\d)/ })).not.toBeInTheDocument();
    expect(within(picks).getByRole('button', { name: /^Tender t9(?!\d)/ })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Solar: 8 unread, 0 closing within 7 days, 9 open' })
    ).toBeInTheDocument();
  });

  it('moves focus to the replacement top pick and then the heading on keyboard dismissal', async () => {
    const user = userEvent.setup();
    renderInbox({
      tenders: [
        tender('t1', { match_score: 95, closing_date: inDays(10) }),
        tender('t2', { match_score: 90, closing_date: inDays(10) })
      ]
    });

    const picks = screen.getByRole('region', { name: 'Top picks' });
    const firstDismiss = within(picks).getByRole('button', { name: 'Dismiss Tender t1 from Top picks' });
    firstDismiss.focus();
    await user.keyboard('{Enter}');

    expect(within(picks).queryByRole('button', { name: /^Tender t1(?!\d)/ })).not.toBeInTheDocument();
    expect(within(picks).getByRole('button', { name: 'Dismiss Tender t2 from Top picks' })).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(screen.getByText(/Nothing unread right now\./)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Top picks' })).toHaveFocus();
  });
});
