// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ExclusionRulesPanel } from '../../src/client/components/sources/ExclusionRulesPanel';
import { FitSpendSection } from '../../src/client/components/sources/FitSpendSection';
import { FitSpendBanner } from '../../src/client/components/inbox/FitSpendBanner';
import {
  ProfileSettingsContext,
  ProfileSettingsProvider,
  type ProfileSettings
} from '../../src/client/components/app/ProfileSettingsContext';
import type { ProfileRules } from '../../src/shared/profileAdmin';
import type { FitSpendReport } from '../../src/shared/profileSpend';

/** P-4a: this profile's own exclusion rules and the $1 a day fit-spend warning. */
const DEFAULT_RULES: ProfileRules = { excludeRepairMaintenance: true, minTenderValuePkr: 25_000_000 };

const report: FitSpendReport = {
  date: '2026-12-23',
  warningUsd: 1,
  activeProfileId: 'profile-2',
  profiles: [
    { profileId: 'profile-1', profileName: 'Education', todayUsd: 0.4, overWarning: false },
    { profileId: 'profile-2', profileName: 'Energy', todayUsd: 1.6, overWarning: true }
  ]
};

function withSettings(ui: React.ReactElement, value: Partial<ProfileSettings> = {}) {
  const settings: ProfileSettings = {
    rules: DEFAULT_RULES,
    spend: report,
    saveRules: async () => 'Rules saved.',
    ...value
  };
  return render(<ProfileSettingsContext.Provider value={settings}>{ui}</ProfileSettingsContext.Provider>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Exclusion rules panel (P-4a)', () => {
  it('shows the saved rules and saves changes for this profile', async () => {
    const user = userEvent.setup();
    const saveRules = vi.fn(async () => 'Rules saved.');
    withSettings(<ExclusionRulesPanel />, { saveRules });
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
    expect(saveRules).toHaveBeenCalledWith({ excludeRepairMaintenance: false, minTenderValuePkr: 10_000_000 });
  });

  it('refuses a value that is not a number', async () => {
    const user = userEvent.setup();
    withSettings(<ExclusionRulesPanel />);
    const floor = await screen.findByLabelText('Value floor in PKR million');
    await user.clear(floor);
    await user.type(floor, 'lots');
    expect(screen.getByText('Enter a number of millions, 0 or more.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save rules' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Fit spend warning (P-4a)', () => {
  it('lists each profile and flags the one over $1 on the AI Tools page', () => {
    withSettings(<FitSpendSection />);
    expect(screen.getByText('Education')).toBeTruthy();
    expect(screen.getByText('Energy')).toBeTruthy();
    expect(screen.getAllByText(/Over \$1 today/)).toHaveLength(1);
  });

  it('warns in the Inbox only about the profile on screen, and says nothing stops', () => {
    withSettings(<FitSpendBanner />);
    const banner = screen.getByTestId('fit-spend-banner');
    expect(banner.textContent).toContain('Energy has spent $1.60');
    expect(banner.textContent).toContain('Checks keep running');
  });

  it('shows no banner when the profile on screen is under $1, or nothing is loaded', () => {
    withSettings(<FitSpendBanner />, { spend: { ...report, activeProfileId: 'profile-1' } });
    expect(screen.queryByTestId('fit-spend-banner')).toBeNull();
    cleanup();
    render(<FitSpendBanner />); // outside the provider, as in other component tests
    expect(screen.queryByTestId('fit-spend-banner')).toBeNull();
  });
});

describe('Profile settings provider (P-4a)', () => {
  it('loads the rules and the spend once and saves rules through the API', async () => {
    const user = userEvent.setup();
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        if (url === '/api/ai/fit-spend') return { ok: true, status: 200, json: async () => report };
        const rules = body ? { ...DEFAULT_RULES, ...body } : DEFAULT_RULES;
        return { ok: true, status: 200, json: async () => ({ rules, message: 'Rules saved.' }) };
      })
    );
    render(
      <ProfileSettingsProvider>
        <ExclusionRulesPanel />
        <FitSpendBanner />
      </ProfileSettingsProvider>
    );
    expect(await screen.findByTestId('fit-spend-banner')).toBeTruthy();
    const floor = await screen.findByLabelText('Value floor in PKR million');
    await waitFor(() => expect((floor as HTMLInputElement).value).toBe('25'));
    await user.clear(floor);
    await user.type(floor, '5');
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    await screen.findByText('Rules saved.');
    expect(calls.find(c => c.method === 'PUT')?.body).toEqual({
      excludeRepairMaintenance: true,
      minTenderValuePkr: 5_000_000
    });
    expect(calls.filter(c => c.url === '/api/ai/fit-spend')).toHaveLength(1);
  });
});
