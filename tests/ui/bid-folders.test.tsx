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

  it('lists folders outside a stage folder and duplicates in Settings', async () => {
    mockFetch(() =>
      summary(true, {
        misplaced: [{ tenderId: 't1', path: 'C:\\O\\Archive\\Bid A', name: 'Bid A' }],
        duplicates: [
          { tenderId: 't2', path: 'C:\\O\\Applied\\Bid B', name: 'Bid B' },
          { tenderId: 't2', path: 'C:\\O\\Planned\\Bid B copy', name: 'Bid B copy' }
        ]
      })
    );
    render(<BidFoldersPanel onMessage={vi.fn()} />);
    expect(await screen.findByTestId('bid-folders-misplaced')).toHaveTextContent('C:\\O\\Archive\\Bid A');
    expect(screen.getByTestId('bid-folders-duplicates')).toHaveTextContent('Bid B copy');
  });

  it('offers an existing opportunity folder, suggested EOI round first, and links to it', async () => {
    const fetchSpy = mockFetch((url, init) => {
      if (url.endsWith('/candidates')) {
        return {
          folders: [
            {
              path: 'C:\\O\\Applied\\Solar (EOI)',
              name: 'Solar (EOI)',
              stage: 'Submitted',
              listings: [],
              suggested: true
            }
          ]
        };
      }
      if (url.endsWith('/link'))
        return { tenderId: 't1', state: 'ok', path: 'C:\\O\\Applied\\Solar (EOI)', message: null };
      return init?.method ? {} : { tenderId: 't1', state: 'none', path: null, message: null };
    });
    const user = userEvent.setup();
    render(<BidFolderButton tender={tender('Under Review')} />);
    expect(await screen.findByTestId('bid-folder-suggested')).toHaveTextContent('Solar (EOI)');
    await user.click(screen.getByRole('button', { name: /Use existing folder/ }));
    await user.click(screen.getByRole('button', { name: 'Use Solar (EOI)' }));
    const link = fetchSpy.mock.calls.find(([url]) => String(url).endsWith('/link'));
    expect(JSON.parse(String(link?.[1]?.body))).toEqual({ path: 'C:\\O\\Applied\\Solar (EOI)', replaceCurrent: true });
    expect(await screen.findByRole('button', { name: /Open folder/ })).toBeInTheDocument();
  });

  it('suggests the folder that already holds this bid’s document', async () => {
    mockFetch(() => ({
      tenderId: 't1',
      state: 'ok',
      path: 'C:\\O\\To Be Decided\\RFP',
      message: null,
      suggestion: { path: 'C:\\O\\Applied\\Solar (EOI)', name: 'Solar (EOI)' }
    }));
    render(<BidFolderButton tender={tender('Under Review')} />);
    expect(await screen.findByTestId('bid-folder-suggestion')).toHaveTextContent(
      'Looks like the same opportunity as Solar (EOI)'
    );
    expect(screen.getByRole('button', { name: 'Use that folder' })).toBeInTheDocument();
  });

  it('supports Browse, Open folder, and optional Create stage folders in BidFoldersPanel', async () => {
    const user = userEvent.setup();
    const fetchSpy = mockFetch((url, init) => {
      if (url === '/api/tenders/bid-folders/browse' && init?.method === 'POST') {
        return { path: 'D:\\Picked\\Opportunities', cancelled: false };
      }
      if (url === '/api/tenders/bid-folders/settings' && init?.method === 'PUT') {
        return {
          ...summary(true),
          settings: {
            enabled: true,
            root: 'D:\\Picked\\Opportunities',
            rootExists: true,
            missingStageFolders: ['To Be Decided', 'Planned']
          }
        };
      }
      if (url === '/api/tenders/bid-folders/open-root' && init?.method === 'POST') {
        return { success: true, path: 'D:\\Picked\\Opportunities' };
      }
      if (url === '/api/tenders/bid-folders/create-stage-folders' && init?.method === 'POST') {
        return {
          created: ['To Be Decided', 'Planned'],
          ...summary(true),
          settings: {
            enabled: true,
            root: 'D:\\Picked\\Opportunities',
            rootExists: true,
            missingStageFolders: []
          }
        };
      }
      return summary(true);
    });

    const onMessage = vi.fn();
    render(<BidFoldersPanel onMessage={onMessage} />);
    await screen.findByText('3 bid folders, all up to date');

    await user.click(screen.getByRole('button', { name: /Browse/ }));
    expect(await screen.findByText(/Missing stage folders: To Be Decided, Planned/i)).toBeInTheDocument();
    expect(onMessage).toHaveBeenCalledWith('Folder location saved.');

    await user.click(screen.getByRole('button', { name: /Open folder/ }));
    await waitFor(() =>
      expect(fetchSpy.mock.calls.some(([url]) => String(url) === '/api/tenders/bid-folders/open-root')).toBe(true)
    );

    await user.click(screen.getByRole('button', { name: /Create stage folders/ }));
    await waitFor(() => expect(onMessage).toHaveBeenCalledWith('Created stage folders: To Be Decided, Planned.'));
    expect(screen.queryByText(/Missing stage folders/i)).not.toBeInTheDocument();
  });
});
