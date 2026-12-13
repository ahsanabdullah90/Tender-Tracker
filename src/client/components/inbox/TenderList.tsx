import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DocumentQueueStatus, Tender } from '../../../shared/types';
import { TenderRow } from './TenderRow';
import { isTenderViewed } from './inboxFilters';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

/** Lists longer than this render only the rows near the visible area. */
export const WINDOW_THRESHOLD = 200;
/** Rows rendered above and below the visible area, so short scrolls and j/k never show a gap. */
const OVERSCAN = 8;
/** Starting guess for a row's height; replaced by the measured average once rows are on screen. */
const ESTIMATED_ROW_PX = 64;
/** Rows rendered before the first measurement of a long list. */
const INITIAL_WINDOW = 40;

interface TenderListProps {
  /** Tenders in display order. */
  tenders: Tender[];
  /** Under urgency sort, the first undated tender; a "No deadline stated" heading goes above it. */
  firstNoDeadlineId?: string | null;
  selectedId: string | null;
  viewedIds: ReadonlySet<string>;
  docQueue?: DocumentQueueStatus;
  fitActive?: boolean;
  /** Must be stable (same function between renders) so unchanged rows skip re-rendering. */
  onSelect: (id: string) => void;
}

/** Rendered rows [start, end) and the row height used for the spacers. */
type Range = { start: number; end: number; rowPx: number };

const nextFrame = (cb: () => void): (() => void) => {
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(() => cb());
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(cb, 16);
  return () => clearTimeout(id);
};

/*
  The Inbox tender list. Short lists render every row. Lists over WINDOW_THRESHOLD render only
  the rows around the visible part of the scrolling pane (the list's parent element), with
  spacer items keeping the scroll height right and aria-setsize / aria-posinset keeping the
  list size right for screen readers. When the selection moves to a row that is not rendered
  (keyboard j/k or arrows), the pane scrolls to it first. Without layout (tests, hidden pane)
  every row is rendered.
*/
export function TenderList(props: TenderListProps) {
  const { tenders, firstNoDeadlineId, selectedId, viewedIds, docQueue, fitActive, onSelect } = props;
  // One set per queue change (keyed by its ids), so each row gets a stable boolean (CL-2).
  const activeKey = (docQueue?.activeTenderIds ?? []).join('|');
  const activeIds = useMemo(() => new Set(activeKey ? activeKey.split('|') : []), [activeKey]);
  const count = tenders.length;
  const windowed = count > WINDOW_THRESHOLD;
  const listRef = useRef<HTMLUListElement | null>(null);
  const rowHeight = useRef(ESTIMATED_ROW_PX);
  const [range, setRange] = useState<Range | null>(null);
  // Until the first measurement, a long list shows its first INITIAL_WINDOW rows.
  const active: Range | null = windowed
    ? range
      ? { ...range, end: Math.min(range.end, count) }
      : { start: 0, end: Math.min(count, INITIAL_WINDOW), rowPx: ESTIMATED_ROW_PX }
    : null;

  const geometry = useCallback(() => {
    const ul = listRef.current;
    const pane = ul?.parentElement;
    if (!ul || !pane || !pane.clientHeight) return null;
    const listTop = ul.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    return { ul, pane, listTop, viewport: pane.clientHeight };
  }, []);

  const measure = useCallback(() => {
    if (!windowed) return;
    const g = geometry();
    if (!g) {
      // No layout to window against: render everything.
      setRange(prev =>
        prev && prev.start === 0 && prev.end === count ? prev : { start: 0, end: count, rowPx: rowHeight.current }
      );
      return;
    }
    let total = 0;
    let n = 0;
    g.ul.querySelectorAll<HTMLElement>(':scope > li[data-row-index]').forEach(li => {
      const h = li.getBoundingClientRect().height;
      if (h > 0) {
        total += h;
        n += 1;
      }
    });
    if (n > 0) rowHeight.current = total / n;
    const h = rowHeight.current;
    const offset = Math.max(0, g.pane.scrollTop - g.listTop);
    const start = Math.min(count, Math.max(0, Math.floor(offset / h) - OVERSCAN));
    const end = Math.min(count, Math.ceil((offset + g.viewport) / h) + OVERSCAN);
    setRange(prev =>
      prev && prev.start === start && prev.end === end && prev.rowPx === h ? prev : { start, end, rowPx: h }
    );
  }, [windowed, count, geometry]);

  // While windowed: measure on the next frame (and whenever the list changes length), then follow
  // scrolling and pane resizes.
  useEffect(() => {
    if (!windowed) return;
    const pane = listRef.current?.parentElement;
    if (!pane) return;
    let cancelFrame: (() => void) | null = null;
    const onScroll = () => {
      if (cancelFrame) return;
      cancelFrame = nextFrame(() => {
        cancelFrame = null;
        measure();
      });
    };
    onScroll();
    pane.addEventListener('scroll', onScroll, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onScroll);
    observer?.observe(pane);
    return () => {
      pane.removeEventListener('scroll', onScroll);
      observer?.disconnect();
      cancelFrame?.();
    };
  }, [windowed, measure]);

  // When the selection moves to a row that is not rendered, scroll the pane to it, then bring the
  // rendered row fully into view. Only reacts to selection changes, so scrolling away by hand is kept.
  const lastSelected = useRef(selectedId);
  const pendingScroll = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (pendingScroll.current) {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-tender-id="${CSS.escape(pendingScroll.current)}"]`);
      if (el) {
        el.scrollIntoView?.({ block: 'nearest' });
        pendingScroll.current = null;
      }
    }
    if (selectedId === lastSelected.current) return;
    lastSelected.current = selectedId;
    if (!active || !selectedId) return;
    const index = tenders.findIndex(t => t.id === selectedId);
    if (index < 0 || (index >= active.start && index < active.end)) return;
    const g = geometry();
    if (!g) return;
    g.pane.scrollTop = Math.max(0, g.listTop + index * active.rowPx - g.viewport / 2);
    pendingScroll.current = selectedId;
    // Browsers fire a scroll event for this; measuring on the next frame covers the rest.
    nextFrame(measure);
  });

  const shown = active ?? { start: 0, end: count };
  const rows: ReactNode[] = [];
  for (let i = shown.start; i < shown.end; i += 1) {
    const t = tenders[i];
    rows.push(
      <li
        key={t.id}
        data-row-index={i}
        aria-setsize={active ? count : undefined}
        aria-posinset={active ? i + 1 : undefined}
      >
        {t.id === firstNoDeadlineId && (
          <div className={`border-b border-line bg-surface-2 px-4 py-1.5 ${SECTION_LABEL_CLASS}`}>
            No deadline stated
          </div>
        )}
        <TenderRow
          tender={t}
          inActiveQueue={activeIds.has(t.id)}
          selected={t.id === selectedId}
          unread={!isTenderViewed(t, viewedIds)}
          fitActive={fitActive}
          onSelect={onSelect}
        />
      </li>
    );
  }

  return (
    <ul
      ref={listRef}
      aria-label={`Tenders (${count})`}
      data-testid="tender-list"
      data-windowed={active && (active.start > 0 || active.end < count) ? 'true' : undefined}
    >
      {active && active.start > 0 && (
        <li aria-hidden="true" data-testid="tender-list-spacer" style={{ height: active.start * active.rowPx }} />
      )}
      {rows}
      {active && active.end < count && (
        <li
          aria-hidden="true"
          data-testid="tender-list-spacer"
          style={{ height: (count - active.end) * active.rowPx }}
        />
      )}
    </ul>
  );
}
