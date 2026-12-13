import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../src/client/ui/index.js';
import { TenderFitSection } from '../../src/client/components/sources/TenderFitSection.js';
import { FilteredOutPanel } from '../../src/client/components/inbox/FilteredOutPanel.js';
import type { FitDisagreementSummary, TenderFitStatus } from '../../src/shared/tenderFit.js';
import type { FilteredTenderPage } from '../../src/shared/filteredTypes.js';

const fitStatus: TenderFitStatus = {
  state: 'ok',
  model: 'claude-haiku',
  engineLabel: 'Claude Haiku',
  runsNow: true,
  profile: 'Education consultancy',
  monthlyCapUsd: 3,
  monthSpendUsd: 0.4,
  pending: 0,
  reviewCount: 1,
  offPeakNow: true,
  nextOffPeakLabel: null,
  lastRun: null
};

const disagreementsSummary: FitDisagreementSummary = {
  totalEvaluated: 5,
  agreed: 3,
  agreementRate: 0.6,
  falseNegatives: 1,
  falsePositives: 1,
  topSectors: [{ sector: 'Education', falseNegatives: 1, falsePositives: 0 }],
  items: [
    {
      tenderId: 't-fn',
      title: 'School Monitoring Survey',
      organization: 'SED',
      portalName: 'PPRA',
      decision: 'track',
      decidedAt: '2026-12-10T10:00:00.000Z',
      fitScore: 32,
      fitReason: 'Low keyword overlap',
      fitSector: 'Education',
      fitWorkType: 'Consultancy',
      fitChanged: false,
      kind: 'false_negative'
    },
    {
      tenderId: 't-fp',
      title: 'Boundary Wall Construction',
      organization: 'Works',
      portalName: 'PPRA',
      decision: 'pass',
      decidedAt: '2026-12-11T10:00:00.000Z',
      fitScore: 78,
      fitReason: 'School civil work',
      fitSector: 'Buildings & Civil',
      fitWorkType: 'Construction',
      fitChanged: false,
      kind: 'false_positive'
    }
  ]
};

describe('Triage feedback UI components', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows FitDisagreementsPanel inside TenderFitSection and filters by disagreement kind', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const u = String(url);
      if (u.includes('kind=false_negative')) {
        return new Response(
          JSON.stringify({
            ...disagreementsSummary,
            items: disagreementsSummary.items.filter(i => i.kind === 'false_negative')
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(disagreementsSummary), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const user = userEvent.setup();
    render(<TenderFitSection status={fitStatus} onChange={vi.fn()} onMessage={vi.fn()} />);

    const toggle = await screen.findByRole('button', { name: /Score disagreements/i });
    await waitFor(() => expect(toggle).toHaveTextContent('2 to review'));
    await user.click(toggle);

    expect(await screen.findByText('School Monitoring Survey')).toBeInTheDocument();
    expect(screen.getByText('Boundary Wall Construction')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Scored low, you wanted/i }));
    await waitFor(() => {
      expect(screen.queryByText('Boundary Wall Construction')).not.toBeInTheDocument();
    });
    expect(screen.getByText('School Monitoring Survey')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('displays FilteredRecoveryBanner after Bring back and applies chosen keyword phrase', async () => {
    const page: FilteredTenderPage = {
      items: [
        {
          id: 'flt-10',
          reference_no: null,
          title: 'Digital Assessment Portal for Schools',
          organization: 'Education Dept',
          portal_id: 'ppra',
          portal_name: 'PPRA',
          direct_url: null,
          description: null,
          publish_date: null,
          closing_date: null,
          estimated_value: null,
          location: null,
          reason: 'no_keyword',
          reason_detail: null,
          had_wanted_word: 0,
          filtered_at: '2026-12-10T10:00:00.000Z',
          last_seen_at: '2026-12-10T10:00:00.000Z'
        }
      ],
      total: 1,
      summary: { total: 1, hadWantedWord: 0, portals: [{ portal_id: 'ppra', portal_name: 'PPRA', count: 1 }] }
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u.startsWith('/api/tenders/filtered?')) {
        return new Response(JSON.stringify(page), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u === '/api/tenders/filtered/restore' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            success: true,
            restored: [{ id: 't-restored', title: 'Digital Assessment Portal for Schools' }],
            suggestions: [
              {
                tenderId: 't-restored',
                tenderTitle: 'Digital Assessment Portal for Schools',
                reason: 'no_keyword',
                blockedIgnoreWord: null,
                suggestedTrackId: 'trk-edu',
                suggestedTrackName: 'Education',
                candidates: [{ phrase: 'digital assessment', kind: 'positive' }],
                note: 'No keyword matched this title. Add a phrase below to a keyword group to catch similar tenders next time.'
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u === '/api/tracks') {
        return new Response(
          JSON.stringify([
            {
              id: 'trk-edu',
              name: 'Education',
              positive_keywords: ['school'],
              negative_keywords: [],
              is_active: 1
            }
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u === '/api/tracks/apply' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ success: true, changeId: 'chg-1', ids: ['trk-edu'], hidden: 0, returned: 2 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const user = userEvent.setup();
    render(
      <ToastProvider>
        <FilteredOutPanel open onClose={vi.fn()} onRestored={vi.fn()} />
      </ToastProvider>
    );

    const restoreBtn = await screen.findByRole('button', { name: /Bring back/i });
    await user.click(restoreBtn);

    const banner = await screen.findByTestId('filtered-recovery-banner');
    expect(banner).toHaveTextContent('Catch similar tenders next time');
    expect(screen.getByRole('button', { name: 'digital assessment' })).toHaveAttribute('aria-pressed', 'true');

    const addBtn = await screen.findByRole('button', { name: /Add to keywords/i });
    await user.click(addBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('filtered-recovery-banner')).not.toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/tracks/apply', expect.objectContaining({ method: 'POST' }));
  });
});
