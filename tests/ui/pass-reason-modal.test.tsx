import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TenderConfirmDialog } from '../../src/client/components/pipeline/TenderConfirmDialog';
import { PipelineArchivePanel } from '../../src/client/components/pipeline/PipelineArchivePanel';
import { Tender } from '../../src/shared/types';

function makeTender(overrides: Partial<Tender> = {}): Tender {
  return {
    id: 't-pass-ui-1',
    canonical_id: 't-pass-ui-1',
    reference_no: 'REF-101',
    title: 'Supply of Solar Panels for Schools',
    organization: 'Education Department',
    portal_id: 'sppra',
    portal_name: 'Sindh SPPRA',
    direct_url: 'https://portalsindh.eprocure.gov.pk/#/',
    secondary_sources: [],
    domain_tracks: ['Solar'],
    matched_keywords: ['solar'],
    match_score: 85,
    publish_date: null,
    closing_date: '2026-12-30T09:00:00.000Z',
    closing_date_formatted: '30 Dec 2026',
    estimated_value: null,
    location: 'Karachi',
    description: 'Supply of solar equipment',
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 1,
    passed_at: null,
    slimmed_at: null,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides
  };
}

describe('Pass confirm dialog & PipelineArchivePanel pass reason UX', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('allows Inbox pass immediately with no reason when Pass tender is clicked', async () => {
    const user = userEvent.setup();
    const onConfirmPass = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <TenderConfirmDialog kind="pass" tender={makeTender()} isOpen onClose={onClose} onConfirm={onConfirmPass} />
    );

    expect(screen.getByText('Pass this tender?')).toBeInTheDocument();
    expect(screen.queryByText(/delete its cached files after 2 minutes/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Pass tender' }));
    await waitFor(() => {
      expect(onConfirmPass).toHaveBeenCalledWith('t-pass-ui-1');
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('combines toggled quick-pick chips and custom note for Inbox pass', async () => {
    const user = userEvent.setup();
    const onConfirmPass = vi.fn().mockResolvedValue(undefined);

    render(
      <TenderConfirmDialog kind="pass" tender={makeTender()} isOpen onClose={vi.fn()} onConfirm={onConfirmPass} />
    );

    await user.click(screen.getByRole('button', { name: 'Out of scope' }));
    await user.click(screen.getByRole('button', { name: 'No JV partner' }));
    await user.type(screen.getByLabelText('Reason for passing (optional)'), 'Requires civil works');
    await user.click(screen.getByRole('button', { name: 'Pass tender' }));

    await waitFor(() => {
      expect(onConfirmPass).toHaveBeenCalledWith('t-pass-ui-1', 'Out of scope — No JV partner — Requires civil works');
    });
  });

  it('shows active bid warnings and needs exactly one reason for Pipeline bids (EX-1b)', async () => {
    const user = userEvent.setup();
    const onConfirmPass = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ path: null })
    } as unknown as Response);

    render(
      <TenderConfirmDialog
        kind="pass"
        tender={makeTender({ pipeline_status: 'Preparing Bid' })}
        isOpen
        onClose={vi.fn()}
        onConfirm={onConfirmPass}
      />
    );

    expect(screen.getByText('Pass this active bid?')).toBeInTheDocument();
    expect(screen.getByText(/delete its cached files after 2 minutes/i)).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Pass & Remove Files' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Price or value' }));
    await user.click(screen.getByRole('button', { name: 'Too little time' }));
    expect(screen.getByRole('button', { name: 'Price or value' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: 'Pass & Remove Files' }));

    await waitFor(() => {
      expect(onConfirmPass).toHaveBeenCalledWith('t-pass-ui-1', 'Too little time');
    });
  });

  it('renders saved pass reason note inside PipelineArchivePanel', () => {
    render(
      <PipelineArchivePanel
        passed={[makeTender({ pipeline_status: 'Passed', status_notes: 'Passed reason: Value too low' })]}
        disabled={false}
        onReopen={vi.fn()}
      />
    );

    expect(screen.getByTestId('passed-tender-note')).toHaveTextContent('Passed reason: Value too low');
  });
});
