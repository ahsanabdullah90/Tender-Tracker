import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Tender } from '../../src/shared/types.js';
import { BidFoldersPanel } from '../../src/client/components/sources/BidFoldersPanel.js';
import { BidFolderButton } from '../../src/client/components/inbox/BidFolderButton.js';

const summary = (enabled: boolean, extra = {}) => ({
  settings: {
    enabled,
    root: 'C:\\OneDrive\\DNK Work\\Opportunities',
    inboxSubfolder: 'To Be Decided',
    rootExists: true
  },
  folders: 3,
  pending: 0,
  errors: [],
  ...extra
});

function mockFetch(handler: (url: string, init?: RequestInit) => unknown) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const body = handler(String(input), init);
    return { ok: true, status: 200, json: async () => body } as Response;
  });
}

const tender = (status: string) => ({ id: 't1', pipeline_status: status, cached_dossiers: [] }) as unknown as Tender;

describe('OneDrive bid folders UI', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the folder count and turns the feature on', async () => {
    const fetchSpy = mockFetch((_url, init) => (init?.method === 'PUT' ? summary(true) : summary(false)));
    const onMessage = vi.fn();
    render(<BidFoldersPanel onMessage={onMessage} />);
    expect(await screen.findByText('Off')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByLabelText('Make a OneDrive folder for every tracked bid'));
    expect(await screen.findByText('3 bid folders, all up to date')).toBeInTheDocument();
    expect(onMessage).toHaveBeenCalledWith('OneDrive bid folders are on.');
    const put = fetchSpy.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({ enabled: true });
  });

  it('warns when folders need attention', async () => {
    mockFetch(() =>
      summary(true, {
        errors: [{ tenderId: 't1', state: 'error', path: null, message: 'a file is open', updatedAt: '' }]
      })
    );
    render(<BidFoldersPanel onMessage={vi.fn()} />);
    expect(await screen.findByText('1 folder needs attention')).toBeInTheDocument();
    expect(screen.getByText('a file is open')).toBeInTheDocument();
  });

  it('offers Open folder for a tracked bid with a folder and opens it', async () => {
    const fetchSpy = mockFetch(url =>
      url.endsWith('/open') ? { success: true } : { tenderId: 't1', state: 'ok', path: 'C:\\x', message: null }
    );
    render(<BidFolderButton tender={tender('Under Review')} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: /Open folder/ }));
    await waitFor(() =>
      expect(fetchSpy.mock.calls.some(([url]) => String(url) === '/api/tenders/t1/bid-folder/open')).toBe(true)
    );
  });

  it('offers Make folder for a bid tracked before the feature, and nothing for Inbox bids', async () => {
    mockFetch(() => ({ tenderId: 't1', state: 'none', path: null, message: null }));
    const { unmount } = render(<BidFolderButton tender={tender('Preparing Bid')} />);
    expect(await screen.findByRole('button', { name: /Make folder/ })).toBeInTheDocument();
    unmount();
    render(<BidFolderButton tender={tender('New Opportunity')} />);
    expect(screen.queryByRole('button', { name: /folder/i })).not.toBeInTheDocument();
  });
});
