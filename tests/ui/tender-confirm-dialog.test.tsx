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
  pipeline_status: 'Under Review',
  cached_dossiers: []
} as unknown as Tender;

describe('TenderConfirmDialog (Pass and Delete share one dialog)', () => {
  it('Pass: a tender the client cancelled comes with that reason already picked', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const cancelled = { ...tender, review_reason: 'corrigendum_cancelled' } as Tender;
    render(<TenderConfirmDialog kind="pass" tender={cancelled} isOpen onClose={vi.fn()} onConfirm={onConfirm} />);
    await user.click(screen.getByRole('button', { name: 'Pass & Remove Files' }));
    expect(onConfirm).toHaveBeenCalledWith('t-confirm-1', 'Cancelled by client');
  });

  it('shows the failure and stays open when the action fails', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onConfirm = vi.fn().mockRejectedValue(new Error('Server said no'));
    render(<TenderConfirmDialog kind="delete" tender={tender} isOpen onClose={onClose} onConfirm={onConfirm} />);
    await user.click(screen.getByRole('button', { name: 'Other' }));
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server said no');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete permanently' })).toBeEnabled();
  });
});
