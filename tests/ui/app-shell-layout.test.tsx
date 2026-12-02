import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AppShell } from '../../src/client/components/AppShell.js';
import { InboxScreen } from '../../src/client/components/InboxScreen.js';
import type { ScanStatus, Tender } from '../../src/shared/types.js';

/*
  Fit-to-window shell contract. jsdom has no layout engine, so this pins the class
  structure; the real geometry is proved by tests/visual/resolution.spec.ts.
*/

const scanStatus: ScanStatus = {
  isScanning: false,
  currentPortal: null,
  progressPercent: 0,
  completedPortals: 0,
  totalPortals: 0,
  newTendersFound: 0,
  corrigendaFound: 0,
  lastScanTimestamp: null
};

describe('fit-to-window shell', () => {
  it('locks the window to the viewport and scrolls only the main column', () => {
    render(
      <AppShell
        section="inbox"
        onNavigate={vi.fn()}
        scanStatus={scanStatus}
        onRunScan={vi.fn()}
        themePref="system"
        onThemePref={vi.fn()}
      >
        <p>content</p>
      </AppShell>
    );
    const column = screen.getByTestId('main-column');
    expect(column.className).toMatch(/\bmin-h-0\b/);
    expect(column.className).toMatch(/\boverflow-y-auto\b/);
    const shell = column.parentElement!;
    expect(shell.className).toMatch(/\bh-dvh\b/);
    expect(shell.className).toMatch(/\boverflow-hidden\b/);
    expect(shell.className).not.toMatch(/min-h-screen/);
  });

  it('lets the Inbox list/detail panes fill the remaining height at lg+ (no magic calc height)', () => {
    const tender = {
      id: 't-1',
      title: 'Solar tender',
      organization: 'WAPDA',
      portal_id: 'sppra',
      portal_name: 'Sindh PPRA',
      closing_date: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      pipeline_status: 'New Opportunity',
      is_bookmarked: 0,
      created_at: '2026-10-01T10:00:00Z',
      updated_at: '2026-10-01T10:00:00Z'
    } as Tender;
    render(
      <InboxScreen
        tenders={[tender]}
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
        onStatusChange={vi.fn().mockResolvedValue(undefined)}
        onAcknowledgeCorrigendum={vi.fn().mockResolvedValue(undefined)}
        onSaveNotes={vi.fn().mockResolvedValue(undefined)}
        onToggleBookmark={vi.fn()}
      />
    );
    const list = screen.getByTestId('tender-list-pane');
    const detail = screen.getByTestId('tender-detail-pane');
    const grid = list.parentElement!;
    expect(grid.className).toMatch(/lg:flex-1/);
    expect(grid.className).toMatch(/lg:grid-rows-\[minmax\(0,1fr\)\]/);
    for (const pane of [list, detail]) {
      expect(pane.className).toMatch(/lg:min-h-0/);
      expect(pane.className).not.toMatch(/100vh|lg:sticky/);
    }
    expect(list.className).toMatch(/overflow-y-auto/);
  });
});
