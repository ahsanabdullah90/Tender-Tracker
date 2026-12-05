import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Tender } from '../../src/shared/types.js';
import type { FilteredTender, FilteredTenderPage } from '../../src/shared/filteredTypes.js';
import { FilteredOutButton } from '../../src/client/components/inbox/FilteredOutPanel.js';
import { ToastProvider } from '../../src/client/ui/index.js';

const row = (over: Partial<FilteredTender>): FilteredTender => ({
  id: 'f1',
  reference_no: 'REF-1',
  title: 'Supply of solar panels for the medical college',
  organization: 'Health Department',
  portal_id: 'ppra_punjab',
  portal_name: 'Punjab PPRA',
  direct_url: 'https://eproc.punjab.gov.pk/t/1',
  closing_date: '2099-01-10T10:00:00Z',
  reason: 'ignore_word',
  reason_detail: '"solar" matched Solar, but the ignore word "medical" stopped it',
  description: null,
  publish_date: null,
  estimated_value: null,
  location: null,
  had_wanted_word: 1,
  worth_a_look: 0,
  similarity: null,
  filtered_at: '2026-12-05T05:00:00Z',
  last_seen_at: '2026-12-05T05:00:00Z',
  ...over
});

const page = (items: FilteredTender[], total = items.length): FilteredTenderPage => ({
  items,
  total,
  summary: {
    total: 2,
    hadWantedWord: 1,
    worthALook: 0,
    portals: [{ portal_id: 'ppra_punjab', portal_name: 'Punjab PPRA', count: 2 }]
  }
});

function mockFetch(handler: (url: string, init?: RequestInit) => unknown) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const body = handler(String(input), init);
    return { ok: true, status: 200, json: async () => body } as Response;
  });
}

describe('Filtered out list (MATCH-7)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the counts on the button without making a request of its own', () => {
    const fetchSpy = mockFetch(() => page([]));
    render(<FilteredOutButton summary={{ total: 42, hadWantedWord: 3 }} onRestored={vi.fn()} />);
    const button = screen.getByRole('button', { name: /Filtered out/ });
    expect(button).toHaveTextContent('42');
    expect(button).toHaveTextContent('3 to check');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('lists each tender with its reason and brings one back into the Inbox', async () => {
    const user = userEvent.setup();
    const restoredTender = { id: 'f1', title: 'Supply of solar panels for the medical college' } as Tender;
    const fetchSpy = mockFetch((_url, init) =>
      init?.method === 'POST'
        ? { success: true, restored: [restoredTender] }
        : page([
            row({}),
            row({
              id: 'f2',
              title: 'Purchase of office chairs',
              reason: 'no_keyword',
              reason_detail: null,
              had_wanted_word: 0
            })
          ])
    );
    const onRestored = vi.fn();
    render(
      <ToastProvider>
        <FilteredOutButton onRestored={onRestored} />
      </ToastProvider>
    );

    await user.click(screen.getByRole('button', { name: /Filtered out/ }));
    expect(await screen.findByText('Supply of solar panels for the medical college')).toBeInTheDocument();
    expect(screen.getByText('Stopped by an ignore word')).toBeInTheDocument();
    expect(screen.getByText(/the ignore word "medical" stopped it/)).toBeInTheDocument();
    expect(screen.getByText('No keyword matched')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Open on portal/ })[0]).toHaveAttribute(
      'href',
      'https://eproc.punjab.gov.pk/t/1'
    );

    await user.click(screen.getAllByRole('button', { name: /Bring back/ })[0]);
    await waitFor(() => expect(onRestored).toHaveBeenCalledWith([restoredTender]));
    const post = fetchSpy.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(String(post?.[0])).toBe('/api/tenders/filtered/restore');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ ids: ['f1'] });
    expect(await screen.findByText('Brought back to the Inbox')).toBeInTheDocument();
  });

  it('searches, narrows to wanted-word rows, and explains an empty or failed list', async () => {
    const user = userEvent.setup();
    const fetchSpy = mockFetch(() => page([]));
    render(<FilteredOutButton onRestored={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /Filtered out/ }));
    expect(await screen.findByText('Nothing has been filtered out yet')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Search filtered tenders'), 'solar');
    await user.click(screen.getByRole('button', { name: /Had a wanted word/ }));
    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.some(([url]) => /search=solar/.test(String(url)) && /wantedOnly=true/.test(String(url)))
      ).toBe(true)
    );
    expect(await screen.findByText('Nothing matches this search')).toBeInTheDocument();

    fetchSpy.mockImplementation(
      async () => ({ ok: false, status: 500, json: async () => ({ error: 'Database is busy' }) }) as Response
    );
    await user.selectOptions(screen.getByLabelText('Portal'), 'ppra_punjab');
    expect(await screen.findByText(/Couldn't load the Filtered out list/)).toBeInTheDocument();
  });
});
