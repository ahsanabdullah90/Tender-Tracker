import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InboxScreen, type InboxScreenProps } from '../../src/client/components/InboxScreen.js';
import { ToastProvider } from '../../src/client/ui/index.js';
import type { Tender } from '../../src/shared/types.js';

/* Confirmation dialogs and result toasts for the Inbox bulk actions (Delete now / Archive expired). */

const DAY = 86_400_000;

function makeTender(id: string, closingOffsetMs: number, extra: Partial<Tender> = {}): Tender {
  return {
    id,
    reference_no: `REF-${id}`,
    title: `Tender ${id}`,
    description: 'Supply works',
    portal_id: 'sppra',
    portal_name: 'Sindh PPRA',
    organization: 'Works Dept',
    closing_date: new Date(Date.now() + closingOffsetMs).toISOString(),
    pipeline_status: 'New Opportunity',
    is_bookmarked: 0,
    needs_review: 0,
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
    ...extra
  } as Tender;
}

function renderInbox(overrides: Partial<InboxScreenProps>) {
  const props: InboxScreenProps = {
    tenders: [],
    tracks: [],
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
    onAcknowledgeCorrigendum: vi.fn().mockResolvedValue(undefined),
    onSaveNotes: vi.fn().mockResolvedValue(undefined),
    onToggleBookmark: vi.fn(),
    ...overrides
  };
  render(
    <ToastProvider>
      <InboxScreen {...props} />
    </ToastProvider>
  );
  return props;
}

describe('Inbox bulk actions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('Delete now asks for confirmation (danger) and Cancel deletes nothing', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderInbox({ tenders: [makeTender('open', 5 * DAY), makeTender('c1', -2 * DAY), makeTender('c2', -3 * DAY)] });

    await user.click(screen.getByRole('button', { name: /Delete now/i }));
    const dialog = screen.getByRole('dialog', { name: 'Delete 2 closed tenders?' });
    expect(dialog).toHaveTextContent('This cannot be undone.');
    expect(dialog).toHaveTextContent(/permanently removed/);
    const confirm = within(dialog).getByRole('button', { name: 'Delete permanently' });
    expect(confirm.className).toContain('text-danger');

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports partial failures after confirming Delete now', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string) =>
        url.includes('c2')
          ? { ok: false, status: 500, json: async () => ({ success: false, error: 'DB locked' }) }
          : { ok: true, json: async () => ({ success: true }) }
      );
    vi.stubGlobal('fetch', fetchMock);
    const onTenderDeleted = vi.fn();
    renderInbox({
      tenders: [makeTender('open', 5 * DAY), makeTender('c1', -2 * DAY), makeTender('c2', -3 * DAY)],
      onTenderDeleted
    });

    await user.click(screen.getByRole('button', { name: /Delete now/i }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Delete 2 closed tenders?' })).getByRole('button', {
        name: 'Delete permanently'
      })
    );

    const toast = await screen.findByTestId('toast');
    expect(toast).toHaveAttribute('role', 'alert');
    expect(toast).toHaveTextContent('Deleted 1 of 2 tenders');
    expect(toast).toHaveTextContent('1 failed: DB locked');
    expect(onTenderDeleted).toHaveBeenCalledWith('c1');
    expect(onTenderDeleted).not.toHaveBeenCalledWith('c2');
  });

  it('Archive expired asks for confirmation and toasts the result', async () => {
    const user = userEvent.setup();
    const onStatusChange = vi.fn().mockResolvedValue(undefined);
    renderInbox({ tenders: [makeTender('e1', -DAY), makeTender('e2', -2 * DAY)], onStatusChange });

    await user.click(screen.getByRole('button', { name: /^Show closed$/i }));
    await user.click(screen.getByRole('button', { name: /Archive expired \(2\)/i }));
    const dialog = screen.getByRole('dialog', { name: 'Archive 2 expired tenders?' });
    expect(dialog).toHaveTextContent(/move to Passed/);
    expect(onStatusChange).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Move to Passed' }));
    await waitFor(() => expect(onStatusChange).toHaveBeenCalledTimes(2));
    expect(onStatusChange).toHaveBeenCalledWith('e1', 'Passed', { source: 'bulk' });
    expect(onStatusChange).toHaveBeenCalledWith('e2', 'Passed', { source: 'bulk' });
    const toast = await screen.findByTestId('toast');
    expect(toast).toHaveAttribute('role', 'status');
    expect(toast).toHaveTextContent('Archived 2 tenders');
  });

  it('keeps archiving after a failure and reports it', async () => {
    const user = userEvent.setup();
    const onStatusChange = vi.fn().mockRejectedValueOnce(new Error('Server busy')).mockResolvedValue(undefined);
    renderInbox({ tenders: [makeTender('e1', -DAY), makeTender('e2', -2 * DAY)], onStatusChange });

    await user.click(screen.getByRole('button', { name: /^Show closed$/i }));
    await user.click(screen.getByRole('button', { name: /Archive expired \(2\)/i }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Archive 2 expired tenders?' })).getByRole('button', {
        name: 'Move to Passed'
      })
    );

    await waitFor(() => expect(onStatusChange).toHaveBeenCalledTimes(2));
    const toast = await screen.findByTestId('toast');
    expect(toast).toHaveTextContent('Archived 1 of 2 tenders');
    expect(toast).toHaveTextContent('1 failed: Server busy');
  });
});
