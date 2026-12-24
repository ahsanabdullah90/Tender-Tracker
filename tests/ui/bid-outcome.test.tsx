import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BidOutcomeDialog } from '../../src/client/components/pipeline/BidOutcomeDialog.js';
import { BidOutcomeLine } from '../../src/client/components/pipeline/BidOutcomeLine.js';
import { EMPTY_OUTCOME_DETAILS } from '../../src/shared/bidOutcome.js';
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
    expect(onConfirm).toHaveBeenCalledWith('Lost', EMPTY_OUTCOME_DETAILS);
    expect(onClose).toHaveBeenCalled();
  });

  it('refuses a score over its total, and does not ask who won when we did', async () => {
    const user = userEvent.setup();
    render(
      <BidOutcomeDialog tender={tenderIn('Submitted')} initialOutcome={null} onClose={vi.fn()} onConfirm={vi.fn()} />
    );
    expect(screen.getByLabelText('Who won (optional)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Won' }));
    expect(screen.queryByLabelText('Who won (optional)')).toBeNull();
    await user.type(screen.getByLabelText('Technical score (optional)'), '520');
    expect(screen.getByRole('button', { name: 'Mark as won' })).toBeEnabled();
    const total = screen.getByLabelText('Technical score is out of (optional)');
    await user.type(total, '100');
    expect(screen.getByText('Technical: enter a score between 0 and 100.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark as won' })).toBeDisabled();
    await user.clear(total);
    await user.type(total, '700');
    expect(screen.getByRole('button', { name: 'Mark as won' })).toBeEnabled();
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

  it('shows a saved result, and adding the winner keeps the fields the dialog does not show', async () => {
    const user = userEvent.setup();
    const saved = {
      ...EMPTY_OUTCOME_DETAILS,
      technical_score: 610,
      technical_max: 700,
      financial_score: 25,
      financial_max: 30,
      technical_weight_pct: 70
    };
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(reply({ ...saved, outcome: 'Lost', recorded_at: 'x' }))
      .mockResolvedValueOnce(reply({ ...saved, outcome: 'Lost', winner: 'Example Ltd', recorded_at: 'x' }));
    render(<BidOutcomeLine tender={tenderIn('Lost')} />);
    expect(await screen.findByText(/Technical 610 of 700 · Financial 25 of 30/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit result' }));
    await user.type(screen.getByLabelText('Who won (optional)'), 'Example Ltd');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Winner: Example Ltd/)).toBeInTheDocument();
    const [url, init] = fetchSpy.mock.calls[1];
    expect(url).toBe('/api/tenders/t-outcome-1/outcome');
    expect(JSON.parse(String(init?.body))).toEqual({ ...saved, winner: 'Example Ltd' });
  });

  it('says so when a score came without its total', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValueOnce(
      reply({ ...EMPTY_OUTCOME_DETAILS, outcome: 'Won', technical_score: 520, recorded_at: 'x' })
    );
    render(<BidOutcomeLine tender={tenderIn('Won')} />);
    expect(await screen.findByText(/Technical 520 \(total not given\)/)).toBeInTheDocument();
  });

  it('asks the server nothing while the bid has no result', () => {
    const fetchSpy = vi.spyOn(global, 'fetch');
    render(<BidOutcomeLine tender={tenderIn('Submitted')} />);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('bid-outcome-line')).toBeNull();
  });
});
