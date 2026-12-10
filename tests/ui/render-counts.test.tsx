import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Tender } from '../../src/shared/types.js';
import { DeadlineChip } from '../../src/client/ui/index.js';
import { createCoalescer } from '../../src/client/utils/coalesce.js';
import { deadlineBoundaryCrossed } from '../../src/client/components/inbox/inboxFilters.js';

/*
  Render-count checks for the Inbox list and the Pipeline board (UI/UX 4.7).
  Every TenderRow and pipeline Card works out its document state with
  getTenderDocProcessingState once per render, so a spy on it counts row and card
  renders. Numbers before 4.7 (150-row Inbox, 40-card board): selecting a row
  re-rendered all 150 rows (+ the detail pane), every 30 s tick re-rendered all 150
  rows, and every 60 s tick re-rendered all 40 cards.
*/

const counter = vi.hoisted(() => ({ calls: 0 }));

vi.mock('../../src/client/components/inbox/Detail', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/client/components/inbox/Detail')>();
  return {
    ...actual,
    getTenderDocProcessingState: (...args: Parameters<typeof actual.getTenderDocProcessingState>) => {
      counter.calls += 1;
      return actual.getTenderDocProcessingState(...args);
    }
  };
});

const { InboxScreen } = await import('../../src/client/components/InboxScreen.js');
const { PipelineScreen } = await import('../../src/client/components/PipelineScreen.js');

const DAY = 86_400_000;

function makeTender(i: number, status: Tender['pipeline_status'] = 'New Opportunity'): Tender {
  return {
    id: `t-${status === 'New Opportunity' ? 'in' : 'pl'}-${i}`,
    canonical_id: `t-${i}`,
    portal_id: 'sppra',
    portal_name: 'Sindh PPRA',
    reference_no: `REF-${i}`,
    title: `Tender number ${i}`,
    organization: 'Works Department',
    description: '',
    estimated_value: '',
    location: '',
    publish_date: new Date(Date.now() - 5 * DAY).toISOString(),
    closing_date: new Date(Date.now() + (i + 3) * DAY).toISOString(),
    direct_url: 'https://example.invalid/t',
    secondary_sources: [],
    domain_tracks: [],
    matched_keywords: [],
    match_score: 50,
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: status,
    status_notes: '',
    is_bookmarked: 0,
    viewed: 0,
    created_at: new Date(Date.now() - 6 * DAY).toISOString(),
    updated_at: new Date(Date.now() - DAY).toISOString()
  } as unknown as Tender;
}

function renderInbox(tenders: Tender[]) {
  return render(
    <InboxScreen
      tenders={tenders}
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
      onAcknowledgeCorrigendum={vi.fn()}
      onSaveNotes={vi.fn()}
      onToggleBookmark={vi.fn()}
    />
  );
}

beforeEach(() => {
  counter.calls = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Render counts (4.7)', () => {
  it('selecting an Inbox row re-renders only the two rows that changed, not the whole list', () => {
    const tenders = Array.from({ length: 150 }, (_, i) => makeTender(i));
    renderInbox(tenders);
    expect(screen.getAllByRole('listitem')).toHaveLength(150);

    counter.calls = 0;
    fireEvent.click(document.querySelector('[data-tender-id="t-in-40"]')!);
    // Before 4.7: 151 (every row + the detail pane). Now: previous row, new row, detail pane(s).
    expect(counter.calls).toBeLessThanOrEqual(6);
    expect(document.querySelector('[data-tender-id="t-in-40"]')).toHaveAttribute('aria-current', 'true');
  });

  it('a 30-second clock tick with no deadline crossed re-renders no Inbox rows', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const tenders = Array.from({ length: 150 }, (_, i) => makeTender(i));
    renderInbox(tenders);
    counter.calls = 0;
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    // Before 4.7: 150 (every row re-rendered on every tick).
    expect(counter.calls).toBe(0);
  });

  it('the Inbox still re-sorts and hides a tender when its deadline passes', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const soon = {
      ...makeTender(0),
      id: 't-soon',
      title: 'Closing in a minute',
      closing_date: new Date(Date.now() + 60_000).toISOString()
    };
    renderInbox([soon, makeTender(1)]);
    expect(screen.getAllByText('Closing in a minute').length).toBeGreaterThan(0);
    act(() => {
      vi.advanceTimersByTime(90_000);
    });
    expect(screen.queryByText('Closing in a minute')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('a document-queue SSE update with the same active tenders re-renders no Inbox rows (CL-2)', () => {
    const tenders = Array.from({ length: 150 }, (_, i) => makeTender(i));
    const queue = (completedInRun: number) =>
      ({
        isFetching: true,
        readyPending: 3,
        readyTenders: 1,
        awaitingScopePending: 0,
        totalPending: 3,
        processing: 1,
        processingTenders: 1,
        activeTenderIds: ['t-in-3'],
        completedInRun
      }) as unknown as import('../../src/shared/types.js').DocumentQueueStatus;
    const props = {
      tenders,
      tracks: [],
      corrigenda: [],
      selectedTrack: 'All',
      onSelectTrack: vi.fn(),
      searchQuery: '',
      onSearchChange: vi.fn(),
      bookmarkedOnly: false,
      onToggleBookmarked: vi.fn(),
      corrigendumOnly: false,
      onToggleCorrigendum: vi.fn(),
      onStatusChange: vi.fn(),
      onAcknowledgeCorrigendum: vi.fn(),
      onSaveNotes: vi.fn(),
      onToggleBookmark: vi.fn()
    };
    const { rerender } = render(<InboxScreen {...props} docQueue={queue(1)} />);
    counter.calls = 0;
    rerender(<InboxScreen {...props} docQueue={queue(2)} />);
    // Before CL-2: 150 (a new docQueue object re-rendered every memoised row). Only the detail pane may repaint.
    expect(counter.calls).toBeLessThanOrEqual(2);
  });

  it('a 60-second tick re-renders no Pipeline cards', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const statuses: Tender['pipeline_status'][] = ['Under Review', 'Preparing Bid', 'Submitted', 'Won'];
    const tenders = Array.from({ length: 40 }, (_, i) => makeTender(i, statuses[i % statuses.length]));
    render(
      <PipelineScreen
        tenders={tenders}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );
    expect(screen.getAllByTestId('pipeline-card')).toHaveLength(40);
    counter.calls = 0;
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    // Before 4.7: 40 (every card re-rendered each minute).
    expect(counter.calls).toBe(0);
  });
});

describe('Long-list windowing (4.7)', () => {
  const ROW_PX = 64;
  const PANE_PX = 640;

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'tender-list-pane' ? PANE_PX : 0;
    });
    // A scroll position per element, and a list whose top moves up as its pane scrolls.
    const scrollTops = new WeakMap<Element, number>();
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
      return scrollTops.get(this) ?? 0;
    });
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, v: number) {
      scrollTops.set(this, v);
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const h = this instanceof HTMLLIElement && this.dataset.rowIndex !== undefined ? ROW_PX : 0;
      const top =
        this instanceof HTMLUListElement && this.parentElement ? -(scrollTops.get(this.parentElement) ?? 0) : 0;
      return {
        x: 0,
        y: top,
        top,
        left: 0,
        right: 0,
        bottom: top + h,
        width: 0,
        height: h,
        toJSON: () => ({})
      } as DOMRect;
    });
    vi.stubGlobal(
      'requestAnimationFrame',
      (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number
    );
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders only the rows near the visible area of a 500-tender list, with the full size announced', async () => {
    renderInbox(Array.from({ length: 500 }, (_, i) => makeTender(i)));
    // The list measures itself on the next animation frame.
    await act(async () => {
      await new Promise(r => setTimeout(r, 5));
    });
    const list = screen.getByTestId('tender-list');
    const rows = list.querySelectorAll('li[data-row-index]');
    // Before 4.7: 500 rows rendered. Now: one pane of rows plus overscan.
    expect(rows.length).toBeLessThanOrEqual(PANE_PX / ROW_PX + 10);
    expect(list).toHaveAttribute('data-windowed', 'true');
    expect(list).toHaveAttribute('aria-label', 'Tenders (500)');
    expect(rows[0]).toHaveAttribute('aria-setsize', '500');
    expect(rows[0]).toHaveAttribute('aria-posinset', '1');
    expect(screen.getAllByTestId('tender-list-spacer')).toHaveLength(1);
  });

  it('renders the rows under the scroll position when the pane scrolls', async () => {
    renderInbox(Array.from({ length: 500 }, (_, i) => makeTender(i)));
    const pane = screen.getByTestId('tender-list-pane');
    pane.scrollTop = 300 * ROW_PX;
    fireEvent.scroll(pane);
    await act(async () => {
      await new Promise(r => setTimeout(r, 5));
    });
    expect(document.querySelector('[data-tender-id="t-in-300"]')).toBeInTheDocument();
    expect(document.querySelector('[data-tender-id="t-in-0"]')).not.toBeInTheDocument();
  });

  it('keyboard j moves the selection past the rendered rows and renders the newly selected row', () => {
    renderInbox(Array.from({ length: 500 }, (_, i) => makeTender(i)));
    for (let i = 0; i < 30; i += 1) fireEvent.keyDown(window, { key: 'j' });
    const row = document.querySelector('[data-tender-id="t-in-30"]');
    expect(row).toBeInTheDocument();
    expect(row).toHaveAttribute('aria-current', 'true');
  });

  it('short lists render every row without windowing', () => {
    renderInbox(Array.from({ length: 50 }, (_, i) => makeTender(i)));
    expect(screen.getByTestId('tender-list').querySelectorAll('li[data-row-index]')).toHaveLength(50);
    expect(screen.getByTestId('tender-list')).not.toHaveAttribute('data-windowed');
  });
});

describe('Smoothness helpers (4.7)', () => {
  it('DeadlineChip updates itself when its label changes, with no parent re-render', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const closing = new Date(Date.now() + 25 * 3_600_000 + 60_000).toISOString();
    render(<DeadlineChip closingDate={closing} />);
    expect(screen.getByText(/Closes in 25h/)).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    expect(screen.getByText(/Closes in 24h/)).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(3_600_000);
    });
    expect(screen.getByText(/Closes in 23h/)).toBeInTheDocument();
    expect(screen.getByText(/Urgent:/)).toBeInTheDocument();
  });

  it('deadlineBoundaryCrossed only reports deadline, 48-hour and 90-day crossings', () => {
    const t0 = Date.parse('2026-12-01T00:00:00Z');
    const dated = { ...makeTender(0), closing_date: new Date(t0 + 49 * 3_600_000).toISOString() };
    expect(deadlineBoundaryCrossed([dated], t0, t0 + 30_000)).toBe(false);
    expect(deadlineBoundaryCrossed([dated], t0, t0 + 2 * 3_600_000)).toBe(true); // enters the 48-hour window
    expect(deadlineBoundaryCrossed([dated], t0 + 48 * 3_600_000, t0 + 50 * 3_600_000)).toBe(true); // closes
    const undated = {
      ...makeTender(1),
      closing_date: null,
      publish_date: new Date(t0 - 90 * DAY + 1000).toISOString()
    };
    expect(deadlineBoundaryCrossed([undated], t0, t0 + 30_000)).toBe(true);
    expect(deadlineBoundaryCrossed([undated], t0 + 60_000, t0 + 90_000)).toBe(false);
  });

  it('createCoalescer folds a burst of 10 calls into a leading and a trailing run', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const c = createCoalescer(fn, 1500);
    for (let i = 0; i < 10; i += 1) c.call();
    // Before 4.7: every documents_updated event refetched straight away (10 runs).
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1500);
    expect(fn).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1500);
    expect(fn).toHaveBeenCalledTimes(2);
    c.call();
    c.call();
    c.cancel();
    vi.advanceTimersByTime(3000);
    expect(fn).toHaveBeenCalledTimes(3);
  });
});
