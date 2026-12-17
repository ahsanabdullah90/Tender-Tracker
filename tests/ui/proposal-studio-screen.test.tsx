import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProposalStudioScreen } from '../../src/client/components/ProposalStudioScreen.js';
import { studioOpportunities } from '../../src/client/components/studio/studioModel.js';
import type { Tender } from '../../src/shared/types.js';

const apiJson = vi.hoisted(() => vi.fn());
vi.mock('../../src/client/utils/apiClient.js', () => ({ apiJson, apiMutate: vi.fn(), apiFetch: vi.fn() }));
vi.mock('../../src/client/components/inbox/ProposalStudioSection.js', () => ({
  ProposalStudioSection: ({ tender }: { tender: Tender }) => (
    <div data-testid="studio-section">Studio for {tender.id}</div>
  )
}));

const tender = (id: string, title: string, status: Tender['pipeline_status'], closing: string | null): Tender => ({
  id,
  canonical_id: id,
  portal_id: 'epads',
  portal_name: 'Federal PPRA',
  reference_no: id,
  title,
  organization: 'Education Department',
  description: '',
  estimated_value: '',
  location: '',
  publish_date: '2026-05-01',
  closing_date: closing,
  closing_date_formatted: '',
  direct_url: `https://example.com/${id}`,
  secondary_sources: [],
  domain_tracks: [],
  matched_keywords: [],
  match_score: 80,
  cached_dossiers: [],
  has_corrigendum: 0,
  pipeline_status: status,
  status_notes: '',
  is_bookmarked: 0,
  viewed: 1,
  created_at: '2026-05-01',
  updated_at: '2026-05-01'
});

const sample = [
  tender('t-late', 'Later bid', 'Planned', '2099-08-01T10:00:00+05:00'),
  tender('t-soon', 'Sooner bid', 'Preparing Bid', '2099-07-01T10:00:00+05:00'),
  tender('t-won', 'Finished bid', 'Won', '2099-06-01T10:00:00+05:00'),
  tender('t-inbox', 'Not tracked', 'New Opportunity', '2099-07-15T10:00:00+05:00'),
  tender('t-passed', 'Passed one', 'Passed', '2099-07-16T10:00:00+05:00')
];

describe('ProposalStudioScreen (S-1)', () => {
  afterEach(() => {
    cleanup();
    apiJson.mockReset();
  });

  it('keeps only tracked stages, open bids first by deadline, finished last', () => {
    expect(studioOpportunities(sample, 'all').map(t => t.id)).toEqual(['t-soon', 't-late', 't-won']);
    expect(studioOpportunities(sample, 'Planned').map(t => t.id)).toEqual(['t-late']);
  });

  it('lists tracked opportunities with stage, deadline and draft count, and opens the Studio for one', async () => {
    apiJson.mockResolvedValue({ counts: { 't-soon': 2 } });
    render(<ProposalStudioScreen tenders={sample} />);
    expect(screen.getByRole('heading', { name: 'Proposal Studio' })).toBeInTheDocument();
    expect(screen.getByText('Pick an opportunity')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Tracked opportunities' });
    const rows = within(list).getAllByRole('button');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Sooner bid');
    await waitFor(() => expect(rows[0]).toHaveTextContent('2 drafts'));
    expect(rows[1]).toHaveTextContent('0 drafts');
    expect(screen.queryByText('Not tracked')).toBeNull();

    await userEvent.click(rows[0]);
    expect(await screen.findByTestId('studio-section')).toHaveTextContent('Studio for t-soon');
    expect(rows[0]).toHaveAttribute('aria-pressed', 'true');
  });

  it('filters by stage and says when a stage is empty', async () => {
    apiJson.mockResolvedValue({ counts: {} });
    render(<ProposalStudioScreen tenders={sample} />);
    await userEvent.selectOptions(screen.getByLabelText('Stage'), 'Won');
    expect(within(screen.getByRole('list', { name: 'Tracked opportunities' })).getAllByRole('button')).toHaveLength(1);
    await userEvent.selectOptions(screen.getByLabelText('Stage'), 'Submitted');
    expect(screen.getByTestId('studio-list-empty')).toHaveTextContent('No opportunities in this stage.');
  });

  it('opens the focused tender straight away', async () => {
    apiJson.mockResolvedValue({ counts: {} });
    render(<ProposalStudioScreen tenders={sample} focusId="t-late" />);
    expect(await screen.findByTestId('studio-section')).toHaveTextContent('Studio for t-late');
  });

  it('shows a retry panel when the tenders could not load', () => {
    const onRetry = vi.fn();
    apiJson.mockResolvedValue({ counts: {} });
    render(<ProposalStudioScreen tenders={[]} loadState="error" loadError="offline" onRetry={onRetry} />);
    expect(screen.getByText("Couldn't load your opportunities")).toBeInTheDocument();
  });
});
