import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AmendmentsBanner } from '../../src/client/components/inbox/AmendmentsBanner.js';
import { DeleteTenderModal } from '../../src/client/components/inbox/DeleteTenderModal.js';
import type { CorrigendumLog, Tender } from '../../src/shared/types.js';

vi.mock('../../src/client/components/inbox/pdfDocument.js', () => ({
  isRenderCancelled: () => false,
  openPdf: () => ({
    destroy: () => undefined,
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        render: () => ({ promise: Promise.resolve(), cancel: () => undefined })
      })
    })
  })
}));

function makeTender(overrides: Partial<Tender> = {}): Tender {
  return {
    id: 't-ui-1',
    canonical_id: 't-ui-1',
    portal_id: 'epms_ppra',
    portal_name: 'Federal PPRA',
    reference_no: 'TS-900',
    title: 'Solarization of Schools',
    organization: 'Education Dept',
    description: '',
    estimated_value: null,
    location: null,
    publish_date: '2026-12-01',
    closing_date: '2026-12-20T09:00:00.000Z',
    closing_date_formatted: '20 Dec 2026',
    direct_url: 'https://epms.ppra.gov.pk/public/tenders/tender-details/900',
    secondary_sources: [],
    domain_tracks: ['Solar'],
    matched_keywords: ['solar'],
    match_score: 90,
    cached_dossiers: [],
    has_corrigendum: 1,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 1,
    created_at: '2026-12-01',
    updated_at: '2026-12-01',
    ...overrides
  } as Tender;
}

describe('AmendmentsBanner corrigendum attachments', () => {
  it('renders Preview and Download links for attached corrigenda and opens the viewer on Preview', async () => {
    const user = userEvent.setup();
    const amendments: CorrigendumLog[] = [
      {
        id: 'corr-1',
        tender_id: 't-ui-1',
        change_type: 'deadline_extension',
        previous_value: '15 Dec 2026',
        new_value: '20 Dec 2026',
        is_acknowledged: 0,
        detected_at: '2026-12-10T08:00:00.000Z'
      }
    ];
    render(
      <AmendmentsBanner
        amendments={amendments}
        tenderId="t-ui-1"
        dossiers={[
          {
            label: 'Tender Notice',
            localPath: '/api/dossiers/t-ui-1/Notice.pdf',
            originalUrl: 'https://example.com/notice.pdf',
            mimeType: 'application/pdf',
            sha256: 'sha-notice',
            docType: 'notice'
          },
          {
            label: 'Corrigendum 1',
            localPath: '/api/dossiers/t-ui-1/Corrigendum-1.pdf',
            originalUrl: 'https://example.com/corrigendum-1.pdf',
            mimeType: 'application/pdf',
            sha256: 'sha-corr-1',
            docType: 'corrigendum'
          }
        ]}
        onAcknowledgeCorrigendum={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const box = screen.getByTestId('amendment-attachments');
    expect(within(box).getByText('Corrigendum 1')).toBeInTheDocument();
    expect(within(box).queryByText('Tender Notice')).not.toBeInTheDocument();

    const download = within(box).getByRole('link', { name: 'Download Corrigendum 1' });
    expect(download).toHaveAttribute('href', '/api/dossiers/t-ui-1/Corrigendum-1.pdf?download=1');

    await user.click(within(box).getByRole('button', { name: 'Preview Corrigendum 1' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('DeleteTenderModal Submitted/Won/Lost protection', () => {
  it('requires a reason and typing DELETE before permanently deleting Submitted, Won, or Lost bids', async () => {
    const user = userEvent.setup();
    const onConfirmDelete = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <DeleteTenderModal
        tender={makeTender({ pipeline_status: 'Submitted' })}
        isOpen={true}
        onClose={vi.fn()}
        onConfirmDelete={onConfirmDelete}
      />
    );

    const guard = screen.getByTestId('protected-bid-delete-guard');
    expect(guard).toHaveTextContent(/cannot be moved to Passed/i);
    expect(guard).toHaveTextContent(/OneDrive folder stays untouched/);
    const confirmBtn = screen.getByRole('button', { name: /Delete permanently/i });
    expect(confirmBtn).toBeDisabled();

    // Only typing DELETE without a reason leaves confirm disabled
    await user.type(screen.getByLabelText(/Type DELETE to confirm/i), 'DELETE');
    expect(confirmBtn).toBeDisabled();

    // Clearing DELETE and entering only a reason still leaves confirm disabled
    await user.clear(screen.getByLabelText(/Type DELETE to confirm/i));
    await user.click(screen.getByRole('button', { name: 'Duplicate record' }));
    expect(screen.getByLabelText(/Reason for deleting/i)).toHaveValue('Duplicate record');
    expect(confirmBtn).toBeDisabled();

    // Entering both reason and DELETE enables permanent deletion and passes the trimmed reason
    await user.type(screen.getByLabelText(/Type DELETE to confirm/i), 'DELETE');
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);
    expect(onConfirmDelete).toHaveBeenCalledWith('t-ui-1', 'Duplicate record');

    for (const stage of ['Won', 'Lost'] as const) {
      onConfirmDelete.mockClear();
      rerender(
        <DeleteTenderModal
          tender={makeTender({ id: `t-ui-${stage}`, pipeline_status: stage })}
          isOpen={true}
          onClose={vi.fn()}
          onConfirmDelete={onConfirmDelete}
        />
      );
      expect(screen.getByTestId('protected-bid-delete-guard')).toHaveTextContent(new RegExp(stage));
      const stageConfirmBtn = screen.getByRole('button', { name: /Delete permanently/i });
      expect(stageConfirmBtn).toBeDisabled();
      await user.type(screen.getByLabelText(/Reason for deleting/i), `Marked ${stage} by mistake`);
      await user.type(screen.getByLabelText(/Type DELETE to confirm/i), 'DELETE');
      await user.click(stageConfirmBtn);
      expect(onConfirmDelete).toHaveBeenCalledWith(`t-ui-${stage}`, `Marked ${stage} by mistake`);
    }

    onConfirmDelete.mockClear();
    rerender(
      <DeleteTenderModal
        tender={makeTender({ id: 't-ui-2', pipeline_status: 'New Opportunity' })}
        isOpen={true}
        onClose={vi.fn()}
        onConfirmDelete={onConfirmDelete}
      />
    );
    expect(screen.queryByTestId('protected-bid-delete-guard')).not.toBeInTheDocument();
    const inboxConfirmBtn = screen.getByRole('button', { name: /Delete permanently/i });
    expect(inboxConfirmBtn).toBeEnabled();
    await user.click(inboxConfirmBtn);
    expect(onConfirmDelete).toHaveBeenCalledWith('t-ui-2');
  });
});
