import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  CommandPalette,
  TENDER_RESULT_LIMIT,
  buildCommands,
  filterCommands,
  type CommandPaletteProps
} from '../../src/client/components/CommandPalette.js';

function handlers() {
  return {
    onClose: vi.fn(),
    onNavigate: vi.fn(),
    onRunScan: vi.fn(),
    onRunDeepScan: vi.fn(),
    onThemePref: vi.fn(),
    onOpenTender: vi.fn()
  };
}

function renderPalette(overrides: Partial<CommandPaletteProps> = {}) {
  const h = handlers();
  render(<CommandPalette open {...h} {...overrides} />);
  return h;
}

function mockTenderSearch(rows: unknown[]) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(rows), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('Command palette (4.5)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('data-display-size');
    localStorage.clear();
  });

  it('lists sections, scans, theme and display size, and filters by every typed word', () => {
    const cmds = buildCommands({
      onNavigate: vi.fn(),
      onRunScan: vi.fn(),
      onRunDeepScan: vi.fn(),
      onThemePref: vi.fn()
    });
    const labels = cmds.map(c => c.label);
    for (const l of ['Today', 'Inbox', 'Pipeline', 'Firm Vault', 'Portals', 'Keywords', 'Settings & data']) {
      expect(labels).toContain(l);
    }
    expect(labels).toEqual(expect.arrayContaining(['Scan now', 'Deep scan', 'Theme: Dark', 'Display size: Large']));
    expect(filterCommands(cmds, 'theme dark').map(c => c.label)).toEqual(['Theme: Dark']);
    expect(filterCommands(cmds, 'BACKUP').map(c => c.label)).toEqual(['Settings & data']);
    expect(filterCommands(cmds, '  ')).toHaveLength(cmds.length);
  });

  it('is a modal combobox controlling a listbox, with arrow keys moving the active option', async () => {
    const user = userEvent.setup();
    const h = renderPalette();
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    const input = within(dialog).getByRole('combobox', { name: 'Type a command or search tenders' });
    expect(input).toHaveFocus();
    const listbox = within(dialog).getByRole('listbox');
    expect(input).toHaveAttribute('aria-controls', listbox.id);
    expect(within(dialog).getByRole('group', { name: 'Go to' })).toBeInTheDocument();

    const options = within(listbox).getAllByRole('option');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id);

    await user.keyboard('{ArrowDown}');
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id);
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(input).toHaveAttribute('aria-activedescendant', options[options.length - 1].id);

    await user.keyboard('{Escape}');
    expect(h.onClose).toHaveBeenCalled();
  });

  it('runs scans, theme and display size commands, closing first', async () => {
    const user = userEvent.setup();
    const h = renderPalette();
    const input = screen.getByRole('combobox');
    await user.type(input, 'deep scan{Enter}');
    expect(h.onClose).toHaveBeenCalledTimes(1);
    expect(h.onRunDeepScan).toHaveBeenCalledTimes(1);

    await user.clear(input);
    await user.type(input, 'theme light');
    await user.click(screen.getByRole('option', { name: 'Theme: Light' }));
    expect(h.onThemePref).toHaveBeenCalledWith('light');

    await user.clear(input);
    await user.type(input, 'display large{Enter}');
    expect(document.documentElement.getAttribute('data-display-size')).toBe('large');
    expect(localStorage.getItem('tt_display_size')).toBe('large');
  });

  it('searches tenders by title or reference and opens the chosen one', async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `t-${i}`,
      title: `Solar plant ${i}`,
      reference_no: `REF-${i}`,
      organization: 'WAPDA'
    }));
    const fetchMock = mockTenderSearch(rows);
    const h = renderPalette();
    await user.type(screen.getByRole('combobox'), 'REF-3');

    const group = await screen.findByRole('group', { name: 'Tenders' });
    expect(fetchMock).toHaveBeenCalled();
    const firstCall = (fetchMock.mock.calls as unknown as [string][])[0][0];
    expect(firstCall).toContain('/api/tenders?search=REF-3');
    expect(within(group).getAllByRole('option')).toHaveLength(TENDER_RESULT_LIMIT);
    expect(within(group).getByRole('option', { name: /Solar plant 0/ })).toHaveTextContent('REF-0 · WAPDA');

    // No command matches "REF-3", so the first tender is active; Enter opens it.
    await user.keyboard('{Enter}');
    expect(h.onOpenTender).toHaveBeenCalledWith('t-0');
    expect(h.onClose).toHaveBeenCalled();
  });

  it('does not search tenders for a single character and says when nothing matches', async () => {
    const user = userEvent.setup();
    const fetchMock = mockTenderSearch([]);
    renderPalette();
    await user.type(screen.getByRole('combobox'), 'q');
    await new Promise(r => setTimeout(r, 260));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    await waitFor(() => expect(screen.getByText('Nothing matches. Try a different word.')).toBeInTheDocument());
  });
});
