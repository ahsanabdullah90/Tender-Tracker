// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ExclusionRulesPanel } from '../../src/client/components/sources/ExclusionRulesPanel';
import { FitSpendSection } from '../../src/client/components/sources/FitSpendSection';
import { FitSpendBanner } from '../../src/client/components/inbox/FitSpendBanner';
import type { FitSpendReport } from '../../src/shared/profileSpend';

/** P-4a: this profile's own exclusion rules and the $1 a day fit-spend warning. */
describe('Exclusion rules panel (P-4a)', () => {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];

  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        const rules = body ?? { excludeRepairMaintenance: true, minTenderValuePkr: 25_000_000 };
        return { ok: true, status: 200, json: async () => ({ rules, message: 'Rules saved.' }) };
      })
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the saved rules and saves changes for this profile', async () => {
    const user = userEvent.setup();
    render(<ExclusionRulesPanel />);
    const floor = await screen.findByLabelText('Value floor in PKR million');
    await waitFor(() => expect((floor as HTMLInputElement).value).toBe('25'));
    const save = screen.getByRole('button', { name: 'Save rules' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.clear(floor);
    await user.type(floor, '10');
    await user.click(screen.getByLabelText(/repair and maintenance/i));
    expect(save.disabled).toBe(false);
    await user.click(save);
    await screen.findByText('Rules saved.');
    expect(calls.find(c => c.method === 'PUT')?.body).toEqual({
      excludeRepairMaintenance: false,
      minTenderValuePkr: 10_000_000
    });
  });

  it('refuses a value that is not a number', async () => {
    const user = userEvent.setup();
    render(<ExclusionRulesPanel />);
    const floor = await screen.findByLabelText('Value floor in PKR million');
    await waitFor(() => expect((floor as HTMLInputElement).value).toBe('25'));
    await user.clear(floor);
    await user.type(floor, 'lots');
    expect(screen.getByText('Enter a number of millions, 0 or more.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save rules' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Fit spend warning (P-4a)', () => {
  const report: FitSpendReport = {
    date: '2026-12-23',
    warningUsd: 1,
    activeProfileId: 'profile-2',
    profiles: [
      { profileId: 'profile-1', profileName: 'Education', todayUsd: 0.4, overWarning: false },
      { profileId: 'profile-2', profileName: 'Energy', todayUsd: 1.6, overWarning: true }
    ]
  };

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => report }))
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists each profile and flags the one over $1 on the AI Tools page', async () => {
    render(<FitSpendSection />);
    expect(await screen.findByText('Education')).toBeTruthy();
    expect(screen.getByText('Energy')).toBeTruthy();
    expect(screen.getAllByText(/Over \$1 today/)).toHaveLength(1);
  });

  it('warns in the Inbox only about the profile on screen, and says nothing stops', async () => {
    render(<FitSpendBanner />);
    const banner = await screen.findByTestId('fit-spend-banner');
    expect(banner.textContent).toContain('Energy has spent $1.60');
    expect(banner.textContent).toContain('Checks keep running');
  });

  it('shows no banner when the profile on screen is under $1', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ...report, activeProfileId: 'profile-1' }) }))
    );
    render(<FitSpendBanner />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId('fit-spend-banner')).toBeNull();
  });
});
