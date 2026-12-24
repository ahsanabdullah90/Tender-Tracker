import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BidOutcomeDialog } from '../../src/client/components/pipeline/BidOutcomeDialog.js';
import { BidOutcomeLine } from '../../src/client/components/pipeline/BidOutcomeLine.js';
import type { Tender } from '../../src/shared/types.js';

const tenderIn = (pipeline_status: Tender['pipeline_status']) =>
  ({
    id: 't-outcome-1',
    title: 'Supply of IT Equipment',
    reference_no: 'KPITB-1',
    portal_name: 'KPPRA',
    pipeline_status,
    cached_dossiers: []
  }) as unknown as Tender;

afterEach(() => vi.restoreAllMocks());

describe('BidOutcomeDialog', () => {
  it('names the bid, focuses the safe button and confirms with empty details', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <BidOutcomeDialog tender={tenderIn('Submitted')} initialOutcome="Lost" onClose={onClose} onConfirm={onConfirm} />
    );
    expect(screen.getByText('Supply of IT Equipment')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep as is' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Mark as lost' }));
    expect(onConfirm).toHaveBeenCalledWith('Lost', { score: null, winner: null });
    expect(onClose).toHaveBeenCalled();
  });

  it('refuses a score over 100, and does not ask who won when we did', async () => {
    const user = userEvent.setup();
    render(
      <BidOutcomeDialog tender={tenderIn('Submitted')} initialOutcome={null} onClose={vi.fn()} onConfirm={vi.fn()} />
    );
    expect(screen.getByLabelText('Who won (optional)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Won' }));
    expect(screen.queryByLabelText('Who won (optional)')).toBeNull();
    await user.type(screen.getByLabelText('Your score out of 100 (optional)'), '120');
    expect(screen.getByText('Enter a number from 0 to 100.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark as won' })).toBeDisabled();
  });

  it('shows the failure and stays open when saving fails', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <BidOutcomeDialog
        tender={tenderIn('Submitted')}
        initialOutcome="Lost"
        onClose={onClose}
        onConfirm={vi.fn().mockRejectedValue(new Error('Server said no'))}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Mark as lost' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server said no');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Mark as lost' })).toBeEnabled();
  });
});

describe('BidOutcomeLine', () => {
  const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

  it('shows a saved result and lets the winner be added later', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(reply({ outcome: 'Lost', score: 64, winner: null, recorded_at: 'x' }))
      .mockResolvedValueOnce(reply({ outcome: 'Lost', score: 64, winner: 'Example Ltd', recorded_at: 'x' }));
    render(<BidOutcomeLine tender={tenderIn('Lost')} />);
    expect(await screen.findByText(/Score 64/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit result' }));
    await user.type(screen.getByLabelText('Who won (optional)'), 'Example Ltd');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Winner: Example Ltd/)).toBeInTheDocument();
    const [url, init] = fetchSpy.mock.calls[1];
    expect(url).toBe('/api/tenders/t-outcome-1/outcome');
    expect(JSON.parse(String(init?.body))).toEqual({ outcome_score: 64, outcome_winner: 'Example Ltd' });
  });

  it('asks the server nothing while the bid has no result', () => {
    const fetchSpy = vi.spyOn(global, 'fetch');
    render(<BidOutcomeLine tender={tenderIn('Submitted')} />);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('bid-outcome-line')).toBeNull();
  });
});
