import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InboxScreen } from '../../src/client/components/InboxScreen.js';
import { TenderFitSection } from '../../src/client/components/sources/TenderFitSection.js';
import type { Tender } from '../../src/shared/types.js';
import type { TenderFitStatus } from '../../src/shared/tenderFit.js';

vi.mock('../../src/client/components/inbox/pdfDocument.js', () => ({
  openPdf: () => ({ promise: new Promise(() => undefined), destroy: () => undefined }),
  isRenderCancelled: () => false
}));

const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

function tender(id: string, extra: Partial<Tender> = {}): Tender {
  return {
    id,
    canonical_id: id,
    portal_id: 'ppra',
    portal_name: 'PPRA',
    reference_no: null,
    title: `Tender ${id}`,
    organization: 'Works Department',
    description: '',
    estimated_value: null,
    location: null,
    publish_date: inDays(-1),
    closing_date: inDays(10),
    closing_date_formatted: '',
    direct_url: 'https://example.com',
    secondary_sources: [],
    domain_tracks: [],
    matched_keywords: [],
    match_score: 0,
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 1,
    created_at: inDays(-1),
    updated_at: inDays(-1),
    ...extra
  } as Tender;
}

const noop = vi.fn();
const inboxProps = {
  tracks: [],
  corrigenda: [],
  selectedTrack: 'All',
  onSelectTrack: noop,
  searchQuery: '',
  onSearchChange: noop,
  bookmarkedOnly: false,
  onToggleBookmarked: noop,
  corrigendumOnly: false,
  onToggleCorrigendum: noop,
  onStatusChange: vi.fn(async () => undefined),
  onSaveNotes: vi.fn(async () => undefined),
  onToggleBookmark: noop
};

function mockFetch(handler: (url: string, init?: RequestInit) => unknown) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const body = handler(String(input), init);
    return { ok: true, status: 200, json: async () => body } as Response;
  });
}

afterEach(() => vi.restoreAllMocks());

describe('Inbox Review list (MATCH-10)', () => {
  const tenders = [
    tender('good', { fit_score: 80, fit_checked_at: inDays(0), fit_review: 0 }),
    tender('low', { fit_score: 20, fit_reason: 'Goods only', fit_checked_at: inDays(0), fit_review: 1 }),
    tender('new')
  ];

  it('keeps low scorers on the Review tab and marks unscored tenders as pending', async () => {
    const user = userEvent.setup();
    mockFetch(() => ({}));
    render(<InboxScreen {...inboxProps} tenders={tenders} fitCheck={{ active: true, review: 1 }} />);

    const list = () => within(screen.getByTestId('tender-list'));
    expect(list().queryByText('Tender low')).not.toBeInTheDocument();
    expect(list().getByText('AI fit 80')).toBeInTheDocument();
    expect(list().getByText('AI check pending')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /Review/ }));
    expect(list().getByText('Tender low')).toBeInTheDocument();
    expect(list().queryByText('Tender good')).not.toBeInTheDocument();
    expect(screen.getByText(/In the Review list: AI fit 20\. Goods only/)).toBeInTheDocument();
  });

  it('moves a Review tender to the Inbox', async () => {
    const user = userEvent.setup();
    const onTenderUpdated = vi.fn();
    const moved = { ...tenders[1], fit_review: 0 };
    const fetchSpy = mockFetch(url => (url.endsWith('/fit-keep') ? { success: true, tender: moved } : {}));
    render(<InboxScreen {...inboxProps} tenders={tenders} onTenderUpdated={onTenderUpdated} />);

    await user.click(screen.getByRole('tab', { name: /Review/ }));
    await user.click(screen.getByRole('button', { name: 'Move to Inbox' }));
    await waitFor(() => expect(onTenderUpdated).toHaveBeenCalledWith(moved));
    expect(fetchSpy).toHaveBeenCalledWith('/api/tenders/low/fit-keep', expect.objectContaining({ method: 'POST' }));
  });

  it('shows no tabs when nothing is in Review', () => {
    mockFetch(() => ({}));
    render(<InboxScreen {...inboxProps} tenders={[tenders[0]]} />);
    expect(screen.queryByRole('tab', { name: /Review/ })).not.toBeInTheDocument();
  });
});

describe('Tender fit settings card', () => {
  const status: TenderFitStatus = {
    state: 'ok',
    model: 'deepseek-flash',
    engineLabel: 'DeepSeek Flash',
    runsNow: false,
    profile: 'We train teachers.',
    monthSpendUsd: 0.04,
    pending: 12,
    reviewCount: 2,
    offPeakNow: false,
    nextOffPeakLabel: '15:00 PKT',
    lastRun: null
  };

  it('edits and saves the line of work, and starts a re-check', async () => {
    const user = userEvent.setup();
    const onMessage = vi.fn();
    const fetchSpy = mockFetch((_url, init) =>
      init?.method === 'PUT' ? { ...status, ...JSON.parse(String(init.body)) } : status
    );
    function Card() {
      const [current, setCurrent] = useState(status);
      return <TenderFitSection status={current} onChange={setCurrent} onMessage={onMessage} />;
    }
    render(<Card />);

    const box = screen.getByDisplayValue('We train teachers.');
    expect(screen.getByText('12 waiting; they are checked from 15:00 PKT.')).toBeInTheDocument();
    expect(screen.queryByText(/when DeepSeek is cheaper/)).toBeNull();
    expect(screen.getByText(/Uses: DeepSeek Flash\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save fit check' })).toBeDisabled();
    expect(screen.queryByLabelText(/budget/i)).toBeNull();
    expect(screen.getByText(/Spent this month: US\$0\.04\./)).toBeInTheDocument();

    await user.clear(box);
    await user.type(box, 'We build schools.');
    await user.click(screen.getByRole('button', { name: 'Save fit check' }));
    await waitFor(() => expect(onMessage).toHaveBeenCalledWith('Tender fit check saved.'));
    expect(JSON.parse(String(fetchSpy.mock.calls.find(([, init]) => init?.method === 'PUT')?.[1]?.body))).toEqual({
      profile: 'We build schools.'
    });

    await user.click(screen.getByRole('button', { name: 'Re-check open tenders' }));
    await waitFor(() => expect(onMessage).toHaveBeenCalledWith('12 tenders will be checked again.'));
  });
});
