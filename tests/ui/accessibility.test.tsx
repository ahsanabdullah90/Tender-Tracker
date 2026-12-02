import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppShell } from '../../src/client/components/AppShell.js';
import { TenderRow } from '../../src/client/components/inbox/TenderRow.js';
import { Button, Flyout, Popover } from '../../src/client/ui/index.js';
import type { ScanStatus, Tender } from '../../src/shared/types.js';

const idleScan: ScanStatus = {
  isScanning: false,
  currentPortal: null,
  progressPercent: 0,
  completedPortals: 0,
  totalPortals: 0,
  newTendersFound: 0,
  corrigendaFound: 0,
  lastScanTimestamp: null
};

const tender = {
  id: 'a11y-1',
  title: 'Supply of solar pumps',
  organization: 'Irrigation Dept',
  portal_name: 'Sindh PPRA',
  domain_tracks: [],
  matched_keywords: [],
  cached_dossiers: [],
  match_score: 0,
  closing_date: null,
  pipeline_status: 'New Opportunity'
} as unknown as Tender;

describe('Accessibility structure (4.6)', () => {
  it('has a skip link to a focusable <main> landmark, and a decorative logo', async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        section="inbox"
        onNavigate={vi.fn()}
        scanStatus={idleScan}
        onRunScan={vi.fn()}
        themePref="system"
        onThemePref={vi.fn()}
      >
        <p>Content</p>
      </AppShell>
    );
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main-content');
    expect(main).toHaveAttribute('tabindex', '-1');
    expect(within(main).getByText('Content')).toBeInTheDocument();

    await user.tab();
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skip).toHaveFocus();
    expect(skip).toHaveAttribute('href', '#main-content');
    expect(document.querySelector('aside img')).toHaveAttribute('alt', '');
  });

  it('says "Unread" in text for screen readers and marks the selected row with aria-current', () => {
    render(
      <ul>
        <li>
          <TenderRow tender={tender} selected unread onSelect={() => {}} />
        </li>
      </ul>
    );
    const row = screen.getByRole('button', { name: /^Unread:\s*Supply of solar pumps/ });
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('Popover gives its trigger aria-expanded, aria-controls and aria-haspopup, and Escape returns focus', async () => {
    const user = userEvent.setup();
    render(
      <Popover
        label="Sort options"
        trigger={({ toggle, triggerProps }) => (
          <button type="button" onClick={toggle} {...triggerProps}>
            Sort
          </button>
        )}
      >
        {() => <Button>Newest first</Button>}
      </Popover>
    );
    const trigger = screen.getByRole('button', { name: 'Sort' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).not.toHaveAttribute('aria-controls');
    await user.click(trigger);
    const panel = screen.getByRole('dialog', { name: 'Sort options' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(trigger).toHaveAttribute('aria-controls', panel.id);
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('Flyout only points aria-controls at a panel that exists', async () => {
    const user = userEvent.setup();
    render(
      <Flyout label="Activity" triggerContent="Activity" triggerLabel="Activity">
        {() => <p>Details</p>}
      </Flyout>
    );
    const trigger = screen.getByRole('button', { name: 'Activity' });
    expect(trigger).not.toHaveAttribute('aria-controls');
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-controls', screen.getByRole('dialog', { name: 'Activity' }).id);
  });
});
