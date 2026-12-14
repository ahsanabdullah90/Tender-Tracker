import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgencyHistoryCard } from '../../src/client/components/inbox/AgencyHistoryCard.js';
import type { AgencyHistorySummary } from '../../src/shared/types.js';

const outcomes = {
  'New Opportunity': 0,
  Watching: 0,
  'Under Review': 1,
  Planned: 0,
  'Preparing Bid': 0,
  Submitted: 2,
  Won: 1,
  Lost: 0,
  Cancelled: 0,
  Passed: 3
};

function mockHistory(body: AgencyHistorySummary | { error: string }, status = 200) {
  return vi
    .spyOn(global, 'fetch')
    .mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}

describe('AgencyHistoryCard (Upgrade 5.2)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows agency stats, outcomes and clickable prior tenders', async () => {
    const fetchSpy = mockHistory({
      organization: 'Higher Education Commission',
      normalizedName: 'higher education commission',
      totalTenders: 7,
      corrigendumCount: 2,
      corrigendumRate: 2 / 7,
      avgLeadTimeDays: 18.5,
      outcomes,
      recent: [
        {
          id: 'prior-1',
          title: 'Campus LAN Upgrade',
          reference_no: 'HEC-1',
          pipeline_status: 'Won',
          closing_date: '2026-01-21T00:00:00Z',
          has_corrigendum: 1
        }
      ]
    });
    const onOpenTender = vi.fn();
    render(<AgencyHistoryCard tenderId="t-1" organization="Higher Education Commission" onOpenTender={onOpenTender} />);

    // Collapsed by default: no request until the operator expands it
    const toggle = screen.getByRole('button', { name: /Agency history/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(fetchSpy).not.toHaveBeenCalled();
    await userEvent.click(toggle);

    expect(await screen.findByTestId('agency-total')).toHaveTextContent('7');
    expect(toggle).toHaveTextContent('7 prior tenders');
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/tenders/t-1/agency-history');
    expect(screen.getByTestId('agency-corrigendum-rate')).toHaveTextContent('29% (2)');
    expect(screen.getByTestId('agency-lead-time')).toHaveTextContent('18.5 days');
    expect(screen.getByTestId('agency-outcome-won')).toHaveTextContent('Won: 1');
    expect(screen.getByTestId('agency-outcome-submitted')).toHaveTextContent('Submitted: 2');
    expect(screen.getByTestId('agency-outcome-under-review')).toHaveTextContent('To be decided: 1');
    expect(screen.getByTestId('agency-outcome-passed')).toHaveTextContent('Passed: 3');

    const prior = screen.getByRole('button', { name: /Campus LAN Upgrade/ });
    expect(within(prior).getByText(/corrigendum/)).toBeInTheDocument();
    await userEvent.click(prior);
    expect(onOpenTender).toHaveBeenCalledWith('prior-1');

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('agency-total')).not.toBeInTheDocument();
  });

  it('renders the empty state for a first-time agency', async () => {
    mockHistory({
      organization: 'Sindh Coastal Authority',
      normalizedName: 'sindh coastal authority',
      totalTenders: 0,
      corrigendumCount: 0,
      corrigendumRate: 0,
      avgLeadTimeDays: null,
      outcomes,
      recent: []
    });
    render(<AgencyHistoryCard tenderId="t-2" organization="Sindh Coastal Authority" />);
    await userEvent.click(screen.getByRole('button', { name: /Agency history/ }));
    expect(await screen.findByTestId('agency-history-empty')).toHaveTextContent(
      'No earlier tenders from Sindh Coastal Authority'
    );
  });

  it('shows a quiet unavailable message when the request fails', async () => {
    mockHistory({ error: 'boom' }, 500);
    render(<AgencyHistoryCard tenderId="t-3" organization="X" />);
    await userEvent.click(screen.getByRole('button', { name: /Agency history/ }));
    expect(await screen.findByText('Agency history is unavailable right now.')).toBeInTheDocument();
  });
});
