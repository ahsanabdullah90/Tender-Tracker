import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataTab } from '../../src/client/components/sources/DataTab.js';

describe('Settings & Data sub-nav (3.7)', () => {
  beforeEach(() => {
    vi.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, json: async () => [] }) as Response);
  });
  afterEach(() => vi.restoreAllMocks());

  it('lists seven sections in order with Danger zone last, each controlling a tabpanel', () => {
    render(<DataTab onClearInbox={vi.fn()} onEraseAll={vi.fn()} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map(t => t.textContent)).toEqual([
      'General',
      'Appearance',
      'AI Tools',
      'Alerts & export',
      'OneDrive folders',
      'Storage & logs',
      'Danger zone'
    ]);
    for (const tab of tabs) {
      const panel = document.getElementById(tab.getAttribute('aria-controls')!);
      expect(panel).toHaveAttribute('role', 'tabpanel');
      expect(panel).toHaveAttribute('aria-labelledby', tab.id);
    }
    expect(screen.getByRole('tab', { name: 'AI Tools' })).toHaveAttribute('aria-selected', 'true');
  });

  it('moves between sections with arrow keys, Home and End', async () => {
    const user = userEvent.setup();
    render(<DataTab onClearInbox={vi.fn()} onEraseAll={vi.fn()} />);
    screen.getByRole('tab', { name: 'AI Tools' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('tab', { name: 'Alerts & export' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Danger zone' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: 'Erase all data' })).toBeInTheDocument();
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'General' })).toHaveFocus();
    expect(screen.getByRole('checkbox', { name: /Auto start app/i })).toBeInTheDocument();
  });

  it('shows saved state, then flags unsaved changes in the nav and above the section', async () => {
    const user = userEvent.setup();
    render(<DataTab onClearInbox={vi.fn()} onEraseAll={vi.fn()} />);
    expect(screen.getByTestId('settings-save-state')).toHaveTextContent('All changes saved.');
    await user.type(within(screen.getByTestId('ai-connection-gemini')).getByLabelText(/API key/), 'AIza-test');
    expect(screen.getByTestId('settings-save-state')).toHaveTextContent('Unsaved changes in AI Tools');
    expect(screen.getByRole('tab', { name: /AI Tools\s*\(unsaved changes\)/ })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Storage & logs' }));
    expect(screen.getByTestId('settings-save-state')).toHaveTextContent('saved as you make them');
  });
});
