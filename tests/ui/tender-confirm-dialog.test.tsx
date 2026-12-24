import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TenderConfirmDialog } from '../../src/client/components/pipeline/TenderConfirmDialog.js';
import type { Tender } from '../../src/shared/types.js';

const tender = {
  id: 't-confirm-1',
  title: 'Supply of IT Equipment',
  reference_no: 'KPITB-1',
  portal_name: 'KPPRA',
  pipeline_status: 'Submitted',
  cached_dossiers: []
} as unknown as Tender;

describe('TenderConfirmDialog (Pass, Lost and Delete share one dialog)', () => {
  it('Lost: names the bid, focuses the safe button and confirms with the tender id only', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<TenderConfirmDialog kind="lost" tender={tender} isOpen onClose={onClose} onConfirm={onConfirm} />);
    expect(screen.getByRole('dialog', { name: /Mark this bid as lost/i })).toBeInTheDocument();
    expect(screen.getByText('Supply of IT Equipment')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep as is' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Mark as lost' }));
    expect(onConfirm).toHaveBeenCalledWith('t-confirm-1');
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the failure and stays open when the action fails', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onConfirm = vi.fn().mockRejectedValue(new Error('Server said no'));
    render(<TenderConfirmDialog kind="lost" tender={tender} isOpen onClose={onClose} onConfirm={onConfirm} />);
    await user.click(screen.getByRole('button', { name: 'Mark as lost' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server said no');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Mark as lost' })).toBeEnabled();
  });
});
