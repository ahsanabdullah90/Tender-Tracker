import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatesToCheckCard } from '../../src/client/components/today/DatesToCheckCard';
import { DateSources } from '../../src/client/components/inbox/DateSources';

const reading = {
  source: 'primary_doc',
  origin_key: 'sha-notice',
  origin: 'notice.pdf',
  closing_date: '2030-03-15T09:00:00.000Z', // explicit-now: only formatted on screen
  seen_at: '2030-03-01T09:00:00.000Z', // explicit-now
  changed_at: '2030-03-01T09:00:00.000Z' // explicit-now
};
const item = (n: number) => ({
  tenderId: `t${n}`,
  title: `Tender ${n}`,
  organization: 'Client',
  portalName: 'PPRA',
  pipelineStatus: n === 0 ? 'Under Review' : 'New Opportunity',
  closingDate: n === 0 ? '2030-03-10T09:00:00.000Z' : null, // explicit-now
  problem: n === 0 ? 'sources_differ' : 'no_date',
  readings: n === 0 ? [reading] : []
});

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('dates to check (UP-6)', () => {
  it('lists the tenders with why, shows the rest on request, and drops a confirmed one', async () => {
    let items = Array.from({ length: 8 }, (_, n) => item(n));
    const posts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posts.push(url);
          items = items.slice(1);
          return json({ success: true });
        }
        return json({ items });
      })
    );
    const onOpen = vi.fn();
    render(<DatesToCheckCard onOpenTender={onOpen} />);

    expect(
      await screen.findByText(/Saved as 10 Mar 2030\. Tender document \(notice\.pdf\): 15 Mar 2030\./)
    ).toBeTruthy();
    expect(screen.queryByText('Tender 7')).toBeNull();
    fireEvent.click(screen.getByText(/\+2 more/));
    expect(screen.getByText('Tender 7')).toBeTruthy();

    fireEvent.click(screen.getByText('Tender 1'));
    expect(onOpen).toHaveBeenCalledWith('t1');

    fireEvent.click(screen.getByText('Saved date is right'));
    await waitFor(() => expect(screen.queryByText('Tender 0')).toBeNull());
    expect(posts).toEqual(['/api/dates-to-check/t0/confirm']);
  });

  it('shows nothing when there is nothing to check', async () => {
    const fetchMock = vi.fn(() => json({ items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<DatesToCheckCard onOpenTender={() => {}} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('shows where a date came from and lets the operator confirm it', async () => {
    let problem: string | null = 'sources_differ';
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === 'POST') problem = null;
        return init?.method === 'POST' ? json({ success: true }) : json({ readings: [reading], problem });
      })
    );
    render(<DateSources tenderId="t0" />);
    expect(fetch).not.toHaveBeenCalled(); // loaded only when opened
    fireEvent.click(screen.getByRole('button', { name: /Closing date sources/ }));

    expect(await screen.findByText(/Tender document \(notice\.pdf\): 15 Mar 2030/)).toBeTruthy();
    fireEvent.click(screen.getByText('Saved date is right'));
    await waitFor(() => expect(screen.queryByText('Saved date is right')).toBeNull());
  });
});
