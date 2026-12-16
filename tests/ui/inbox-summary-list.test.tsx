import { AlertsNavProvider } from '../../src/client/components/alerts/AlertsContext.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { InboxScreen } from '../../src/client/components/InboxScreen.js';
import { ToastProvider } from '../../src/client/ui';
import type { Tender } from '../../src/shared/types.js';

vi.mock('../../src/client/components/inbox/pdfDocument.js', () => ({
  openPdf: () => ({ promise: new Promise(() => undefined), destroy: () => undefined }),
  isRenderCancelled: () => false
}));

const slimTender = {
  id: 'tender-1',
  canonical_id: 'tender-1',
  portal_id: 'punjab_eproc',
  portal_name: 'Punjab PPRA',
  reference_no: 'REF-101',
  title: 'Solarization of District Headquarters Hospitals',
  organization: 'Specialized Healthcare Department',
  description: 'Turnkey solar PV system',
  estimated_value: 'PKR 45,000,000',
  location: 'Lahore',
  publish_date: '2026-05-01',
  closing_date: new Date(Date.now() + 30 * 86400000).toISOString(),
  closing_date_formatted: '30-08-2026',
  direct_url: 'https://example.com/t1',
  secondary_sources: [],
  domain_tracks: [],
  matched_keywords: [],
  match_score: 95,
  cached_dossiers: [],
  has_corrigendum: 0,
  pipeline_status: 'New Opportunity',
  status_notes: '',
  is_bookmarked: 0,
  viewed: 0,
  bid_brief: null,
  structured_summary: null,
  gap_report: null,
  created_at: '2026-05-01',
  updated_at: '2026-05-01'
} as unknown as Tender;

function renderInbox(summaryList: boolean) {
  return render(
    <AlertsNavProvider pending={[]} openAlerts={vi.fn()}>
      <ToastProvider>
        <InboxScreen
          tenders={[slimTender]}
          summaryList={summaryList}
          tracks={[]}
          corrigenda={[]}
          selectedTrack="All"
          onSelectTrack={vi.fn()}
          searchQuery=""
          onSearchChange={vi.fn()}
          bookmarkedOnly={false}
          onToggleBookmarked={vi.fn()}
          corrigendumOnly={false}
          onToggleCorrigendum={vi.fn()}
          onStatusChange={vi.fn()}
          onSaveNotes={vi.fn()}
          onToggleBookmark={vi.fn()}
        />
      </ToastProvider>
    </AlertsNavProvider>
  );
}

function mockFetch(urls: string[]) {
  return vi.spyOn(global, 'fetch').mockImplementation(async input => {
    const url = String(input);
    urls.push(url);
    const body = url.endsWith('/api/tenders/tender-1')
      ? { ...slimTender, bid_brief: { bidSecurityAmount: 'PKR 123,456 hydrated', requiredRegistrations: [] } }
      : {};
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as Response;
  });
}

describe('Inbox list of summary rows (D4-1)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('loads the open tender brief on demand when the list carries summary rows', async () => {
    const urls: string[] = [];
    mockFetch(urls);
    renderInbox(true);
    expect(await screen.findByText('PKR 123,456 hydrated')).toBeInTheDocument();
    expect(urls.filter(u => u.endsWith('/api/tenders/tender-1'))).toHaveLength(1);
  });

  it('does not fetch the tender again when the list already has full rows', async () => {
    const urls: string[] = [];
    mockFetch(urls);
    renderInbox(false);
    await waitFor(() => expect(screen.getAllByText(/Solarization of District Headquarters/).length).toBeGreaterThan(0));
    expect(urls.some(u => u.endsWith('/api/tenders/tender-1'))).toBe(false);
  });
});
