import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MenuButton } from '../../src/client/ui/index.js';
import { Detail } from '../../src/client/components/inbox/Detail.js';
import { DetailHeader } from '../../src/client/components/inbox/DetailHeader.js';
import {
  deadlineProvenance,
  getTenderDocProcessingState,
  hasAutoFetchableDocuments
} from '../../src/client/components/inbox/detailHelpers.js';
import type { Tender } from '../../src/shared/types.js';

function makeTender(overrides: Partial<Tender> = {}): Tender {
  return {
    id: 't-act',
    canonical_id: 't-act',
    portal_id: 'ppra',
    portal_name: 'PPRA EPMS',
    reference_no: 'ACT-1',
    title: 'Action Bar Tender',
    organization: 'Org',
    description: '',
    estimated_value: null,
    location: null,
    publish_date: null,
    closing_date: new Date(Date.now() + 10 * 86400000).toISOString(),
    closing_date_formatted: '',
    direct_url: 'https://example.com/act',
    secondary_sources: [],
    domain_tracks: [],
    matched_keywords: [],
    match_score: 50,
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 0,
    created_at: '2026-11-01',
    updated_at: '2026-11-01',
    ...overrides
  };
}

function renderHeader(tender: Tender, overrides: Partial<React.ComponentProps<typeof DetailHeader>> = {}) {
  const handlers = {
    onTrack: vi.fn(),
    onWatch: vi.fn(),
    onPass: vi.fn(),
    onConfirmReview: vi.fn(),
    onToggleBookmark: vi.fn(),
    onFetchDocuments: vi.fn(),
    onRetryDocuments: vi.fn(),
    onRefreshTender: vi.fn(),
    onCopySummary: vi.fn(),
    onDeleteRequest: vi.fn()
  };
  render(
    <DetailHeader
      tender={tender}
      provenance={deadlineProvenance(tender)}
      docState={getTenderDocProcessingState(tender)}
      reviewBusy={false}
      fetchingDocs={false}
      retryingDocs={false}
      refreshing={false}
      copiedSummary={false}
      {...handlers}
      {...overrides}
    />
  );
  return handlers;
}

describe('MenuButton (menu button pattern)', () => {
  const items = (onA = vi.fn(), onC = vi.fn()) => [
    { id: 'a', label: 'Alpha', onSelect: onA },
    { id: 'b', label: 'Bravo', disabled: true, onSelect: vi.fn() },
    { id: 'c', label: 'Charlie', onSelect: onC }
  ];

  it('opens from the keyboard, moves with arrows/Home/End, skips disabled items, and Escape returns focus', async () => {
    const user = userEvent.setup();
    render(<MenuButton label="More actions" triggerContent="More" items={items()} />);
    const trigger = screen.getByRole('button', { name: 'More actions' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    trigger.focus();
    await user.keyboard('{ArrowDown}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'More actions' });
    expect(within(menu).getByRole('menuitem', { name: 'Alpha' })).toHaveFocus();
    expect(within(menu).getByRole('menuitem', { name: 'Bravo' })).toHaveAttribute('aria-disabled', 'true');

    await user.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('menuitem', { name: 'Charlie' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('menuitem', { name: 'Alpha' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(within(menu).getByRole('menuitem', { name: 'Charlie' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(within(menu).getByRole('menuitem', { name: 'Alpha' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('ArrowUp opens on the last item; choosing an item runs it, closes and refocuses the trigger', async () => {
    const user = userEvent.setup();
    const onC = vi.fn();
    render(<MenuButton label="More actions" triggerContent="More" items={items(vi.fn(), onC)} />);
    const trigger = screen.getByRole('button', { name: 'More actions' });
    trigger.focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Charlie' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onC).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes on an outside click', async () => {
    const user = userEvent.setup();
    render(
      <>
        <MenuButton label="More actions" triggerContent="More" items={items()} />
        <button type="button">Elsewhere</button>
      </>
    );
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe('Detail action bar', () => {
  it('keeps Track / Watch / Pass in the primary row with icon buttons for Bookmark and Open on portal', () => {
    renderHeader(makeTender());
    const header = screen.getByTestId('detail-header');
    expect(within(header).getByRole('button', { name: 'Track this bid' })).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: /Watch for extension/ })).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Pass' })).toBeInTheDocument();
    const bookmark = within(header).getByRole('button', { name: 'Bookmark' });
    expect(bookmark).toHaveAttribute('title', 'Bookmark (B)');
    const portal = within(header).getByRole('link', { name: 'Open on portal' });
    expect(portal).toHaveAttribute('href', 'https://example.com/act');
    expect(portal).toHaveAttribute('title', 'Open on portal (O)');
    // Secondary actions are not in the primary row any more
    expect(within(header).queryByRole('button', { name: /Refresh info|Copy summary|Delete tender/ })).toBeNull();
  });

  it('puts the secondary actions in the More menu and runs them', async () => {
    const user = userEvent.setup();
    const h = renderHeader(makeTender());
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const menu = screen.getByRole('menu', { name: 'More actions' });
    const names = within(menu)
      .getAllByRole('menuitem')
      .map(el => el.textContent?.trim());
    expect(names).toEqual([
      'Fetch documents',
      'Refresh info',
      'Copy summary',
      'Add to calendar (.ics)',
      'Delete tender'
    ]);
    expect(within(menu).getByRole('menuitem', { name: /Add to calendar/ })).toHaveAttribute(
      'href',
      '/api/export/ics?tenderId=t-act'
    );
    await user.click(within(menu).getByRole('menuitem', { name: 'Delete tender' }));
    expect(h.onDeleteRequest).toHaveBeenCalledTimes(1);
  });

  it('offers Retry document fetch only when a document download failed, and omits .ics without a deadline', async () => {
    const user = userEvent.setup();
    const h = renderHeader(makeTender({ doc_fetch_status: 'failed', closing_date: null }));
    expect(screen.getByText(/Some documents failed/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: /Add to calendar/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Retry document fetch' }));
    expect(h.onRetryDocuments).toHaveBeenCalledTimes(1);
  });

  it('drops the review banner Pass that duplicated the main Pass, but keeps Pass as cancelled', () => {
    renderHeader(makeTender({ needs_review: 1, review_reason: 'deadline_unparsed' }));
    const banner = screen.getByRole('alert');
    expect(within(banner).getByRole('button', { name: 'Confirm' })).toBeInTheDocument();
    expect(within(banner).queryByRole('button', { name: /Pass/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Pass' })).toHaveLength(1);
  });

  it('keeps Pass as cancelled in the review banner for cancelled tenders', async () => {
    const user = userEvent.setup();
    const h = renderHeader(makeTender({ needs_review: 1, review_reason: 'corrigendum_cancelled' }));
    await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Pass as cancelled' }));
    expect(h.onPass).toHaveBeenCalledTimes(1);
  });
});

describe('Detail Change history key isolation & BrightSpyre auto-fetch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps exactly one Change history section when switching tenders from the Chat tab', async () => {
    const user = userEvent.setup();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/chat')) {
        return { ok: true, status: 200, json: async () => ({ messages: [], indexed: true }) } as unknown as Response;
      }
      if (url.includes('/api/alerts')) {
        return { ok: true, status: 200, json: async () => ({ alerts: [] }) } as unknown as Response;
      }
      if (url.includes('/agency-history')) {
        return { ok: true, status: 200, json: async () => ({ tenders: [] }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
    });

    const withDoc = (id: string, title: string) =>
      makeTender({
        id,
        canonical_id: id,
        title,
        cached_dossiers: [
          {
            originalName: `${id}.pdf`,
            localPath: `/tmp/${id}.pdf`,
            originalUrl: `https://example.com/${id}.pdf`,
            mimeType: 'application/pdf',
            sha256: `sha256-${id}`,
            docType: 'rfp',
            label: 'RFP'
          }
        ]
      });

    const t1 = withDoc('t-key-1', 'First Tender');
    const t2 = withDoc('t-key-2', 'Second Tender');
    const t3 = withDoc('t-key-3', 'Third Tender');
    const onSaveNotes = vi.fn(async () => {});
    const onToggleBookmark = vi.fn();

    const { rerender } = render(
      <Detail tender={t1} corrigenda={[]} onSaveNotes={onSaveNotes} onToggleBookmark={onToggleBookmark} />
    );
    expect(screen.getAllByTestId('tender-change-history')).toHaveLength(1);

    await user.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(screen.getAllByTestId('tender-change-history')).toHaveLength(1);

    rerender(<Detail tender={t2} corrigenda={[]} onSaveNotes={onSaveNotes} onToggleBookmark={onToggleBookmark} />);
    expect(screen.getAllByTestId('tender-change-history')).toHaveLength(1);

    await user.click(screen.getByRole('tab', { name: 'Chat' }));
    rerender(<Detail tender={t3} corrigenda={[]} onSaveNotes={onSaveNotes} onToggleBookmark={onToggleBookmark} />);
    expect(screen.getAllByTestId('tender-change-history')).toHaveLength(1);

    const dupKeyErrors = consoleErrorSpy.mock.calls.filter(args =>
      args.some(arg => typeof arg === 'string' && arg.includes('Encountered two children with the same key'))
    );
    expect(dupKeyErrors).toHaveLength(0);
  });

  it('auto-fetches across all shared detail-discovery portals until doc_fetch_status is complete', () => {
    const detailCases: Array<[string, string]> = [
      ['brightspyre', 'https://resume.brightspyre.com/jobs/ywnb_IGsUj5BZQwqrUaaDZGpILwr'],
      ['sppra', 'https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-123&pdid=717352'],
      ['kppra', 'https://portalkp.eprocure.gov.pk/#/?tender=EPADS-K-123&pdid=639253'],
      ['bppra', 'https://bpptwo.vdc.services:9446/Reports/ViewTender.aspx?id=7788'],
      ['gilgit', 'https://gbppra.gov.pk/procurementdetails/4512'],
      ['undp', 'https://procurement-notices.undp.org/view_negotiation.cfm?nego_id=51781'],
      ['ungm', 'https://www.ungm.org/Public/Notice/325518'],
      ['worldbank', 'https://projects.worldbank.org/en/projects-operations/procurement-detail/OP00486928'],
      ['kptevta', 'https://kptevta.gov.pk/tender-for-solar-equipment/'],
      ['tender_services', 'https://tenderservice.pk/45678/solar-works'],
      ['epms_ppra', 'https://epms.ppra.gov.pk/public/tenders/tender-details/TS001'],
      ['fde', 'https://fde.gov.pk/download/procurement-of-furniture/']
    ];

    for (const [portalId, directUrl] of detailCases) {
      const t = makeTender({ portal_id: portalId, direct_url: directUrl, doc_fetch_status: 'none' });
      expect(hasAutoFetchableDocuments(t), portalId).toBe(true);
      expect(hasAutoFetchableDocuments({ ...t, doc_fetch_status: 'complete' }), `${portalId}:complete`).toBe(false);
    }

    const nonDetailCases: Array<[string, string]> = [
      ['brightspyre', 'https://resume.brightspyre.com/jobs?category=604'],
      ['undp', 'https://procurement-notices.undp.org/index.cfm'],
      ['ungm', 'https://www.ungm.org/Public/Notice'],
      ['tender_services', 'https://tenderservice.pk']
    ];
    for (const [portalId, directUrl] of nonDetailCases) {
      expect(
        hasAutoFetchableDocuments(makeTender({ portal_id: portalId, direct_url: directUrl, doc_fetch_status: 'none' })),
        `non-detail:${portalId}`
      ).toBe(false);
    }
  });
});
