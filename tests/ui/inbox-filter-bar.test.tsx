import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InboxFilterBar, type InboxFilterBarProps } from '../../src/client/components/inbox/InboxFilterBar.js';
import { InboxScreen } from '../../src/client/components/InboxScreen.js';
import { INBOX_SHORTCUTS } from '../../src/client/components/inbox/ShortcutsDialog.js';
import type { Tender } from '../../src/shared/types.js';

function props(overrides: Partial<InboxFilterBarProps> = {}): InboxFilterBarProps {
  return {
    portalSummary: [
      { portal_id: 'ppra', portal_name: 'PPRA EPMS', total_count: 12, unread_count: 3 },
      { portal_id: 'kppra', portal_name: 'KPPRA (Khyber)', total_count: 5, unread_count: 0 }
    ],
    selectedPortalId: 'All',
    onSelectPortal: vi.fn(),
    tracks: [{ id: 't1', name: 'Solar', positive_keywords: [], negative_keywords: [], is_active: 1 }],
    selectedTrack: 'All',
    onSelectTrack: vi.fn(),
    closingSoonCount: 2,
    closingSoonOnly: false,
    onToggleClosingSoon: vi.fn(),
    watchingCount: 1,
    watchingOnly: false,
    onToggleWatching: vi.fn(),
    unreadCount: 3,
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
    hiddenClosedCount: 4,
    ...overrides
  };
}

describe('InboxFilterBar', () => {
  it('shows toggles with counts and pressed state, and calls their handlers', async () => {
    const user = userEvent.setup();
    const p = props({ closingSoonOnly: true });
    render(<InboxFilterBar {...p} />);

    const group = screen.getByRole('group', { name: 'Inbox filters' });
    expect(within(group).getByRole('button', { name: 'Closing within 3 days (2)' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(group).getByRole('button', { name: 'Watching (1)' })).toHaveAttribute('aria-pressed', 'false');

    await user.click(screen.getByRole('button', { name: 'Unread (3)' }));
    await user.click(screen.getByRole('button', { name: 'Watching (1)' }));
    await user.click(screen.getByRole('button', { name: 'Closing within 3 days (2)' }));
    expect(p.onToggleUnread).toHaveBeenCalledTimes(1);
    expect(p.onToggleWatching).toHaveBeenCalledTimes(1);
    expect(p.onToggleClosingSoon).toHaveBeenCalledTimes(1);
  });

  it('portal menu shows unread badges, filters by name, closes and returns focus on Escape', async () => {
    const user = userEvent.setup();
    const p = props();
    render(<InboxFilterBar {...p} />);

    const trigger = screen.getByRole('button', { name: /^Portal:\s*All portals\s*3\s*unread$/ });
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('dialog', { name: 'Choose portal' });
    expect(within(menu).getByRole('textbox', { name: 'Find portal' })).toHaveFocus();

    await user.type(within(menu).getByRole('textbox', { name: 'Find portal' }), 'kpp');
    expect(within(menu).queryByRole('button', { name: /PPRA EPMS/ })).not.toBeInTheDocument();
    expect(within(menu).getByRole('button', { name: /KPPRA \(Khyber\)/ })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('renders removable chips for active filters and Clear all', async () => {
    const user = userEvent.setup();
    const p = props({
      selectedPortalId: 'kppra',
      selectedTrack: 'Solar',
      selectedRunwayDate: '2026-12-05',
      searchQuery: 'pumps',
      filtering: true
    });
    render(<InboxFilterBar {...p} />);

    await user.click(screen.getByRole('button', { name: 'Remove filter Portal: KPPRA (Khyber)' }));
    expect(p.onSelectPortal).toHaveBeenCalledWith('All');
    await user.click(screen.getByRole('button', { name: 'Remove filter Domain: Solar' }));
    expect(p.onSelectTrack).toHaveBeenCalledWith('All');
    await user.click(screen.getByRole('button', { name: 'Remove filter Closing on 2026-12-05' }));
    expect(p.onClearRunwayDate).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Remove filter Search: pumps' }));
    expect(p.onClearSearch).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(p.onClearAll).toHaveBeenCalled();
  });

  it('hides Clear all when nothing is filtered and keeps Sort and Show closed in the Sort popover', async () => {
    const user = userEvent.setup();
    const p = props();
    render(<InboxFilterBar {...p} />);
    expect(screen.queryByRole('button', { name: 'Clear all' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Sort: Closing soonest' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'newest');
    expect(p.onSortChange).toHaveBeenCalledWith('newest');
    await user.click(screen.getByRole('checkbox', { name: 'Show closed tenders (4)' }));
    expect(p.onToggleShowClosed).toHaveBeenCalled();
  });
});

describe('Inbox keyboard shortcuts dialog', () => {
  const tender: Tender = {
    id: 'kb-1',
    canonical_id: 'kb-1',
    portal_id: 'ppra',
    portal_name: 'PPRA EPMS',
    reference_no: 'KB-1',
    title: 'Keyboard Tender',
    organization: 'Org',
    description: '',
    estimated_value: null,
    location: null,
    publish_date: null,
    closing_date: new Date(Date.now() + 10 * 86400000).toISOString(),
    closing_date_formatted: '',
    direct_url: 'https://example.com/kb',
    secondary_sources: [],
    domain_tracks: [],
    matched_keywords: [],
    match_score: 50,
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 0,
    created_at: '2026-11-01',
    updated_at: '2026-11-01'
  };

  function renderInbox() {
    return render(
      <InboxScreen
        tenders={[tender]}
        tracks={[]}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );
  }

  it('opens from the ? button, lists every shortcut, and closes', async () => {
    const user = userEvent.setup();
    renderInbox();
    await user.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    for (const s of INBOX_SHORTCUTS) expect(within(dialog).getByText(s.action)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Done' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();
  });

  it('opens with the ? key, but not while typing in the search box', async () => {
    const user = userEvent.setup();
    renderInbox();
    await user.click(screen.getByRole('textbox', { name: 'Search tenders' }));
    await user.keyboard('?');
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();

    (document.activeElement as HTMLElement).blur();
    await user.keyboard('?');
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
  });

  it('keeps the deadline strip collapsed by default and remembers it open in localStorage', async () => {
    const user = userEvent.setup();
    localStorage.removeItem('tt_deadline_strip_open');
    const { unmount } = renderInbox();

    const toggle = screen.getByRole('button', { name: 'Closing in 15 days: 1' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Closing dates, next 15 days' })).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 'Closing dates, next 15 days' })).toBeInTheDocument();
    expect(localStorage.getItem('tt_deadline_strip_open')).toBe('1');

    unmount();
    renderInbox();
    expect(screen.getByRole('button', { name: 'Closing in 15 days: 1' })).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('button', { name: 'Closing in 15 days: 1' }));
    expect(localStorage.getItem('tt_deadline_strip_open')).toBe('0');
  });

  it('no longer shows the sources-checked summary or inline shortcut hints in the title', () => {
    renderInbox();
    expect(screen.queryByTestId('sources-checked-summary')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Shortcuts:/)).not.toBeInTheDocument();
  });
});
