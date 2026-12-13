import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { FitCheckCard } from '../../src/client/components/today/FitCheckCard.js';
import { fitCheckWarning } from '../../src/client/components/today/todayData.js';
import type { FitScorecard } from '../../src/shared/fitScorecard.js';
import type { TenderFitStatus } from '../../src/shared/tenderFit.js';

const HOUR = 3_600_000;
const NOW = Date.now();

function status(overrides: Partial<TenderFitStatus> = {}): TenderFitStatus {
  // Only what the card reads, plus what else the type names today.
  return {
    state: 'ok',
    model: 'claude-haiku',
    engineLabel: 'Claude Haiku',
    runsNow: true,
    profile: '',
    monthSpendUsd: 0.1,
    pending: 12,
    reviewCount: 4,
    offPeakNow: false,
    nextOffPeakLabel: null,
    lastRun: {
      at: new Date(NOW - HOUR).toISOString(),
      checked: 5,
      movedToReview: 1,
      broughtBack: 0,
      error: null
    },
    ...overrides
  } as TenderFitStatus;
}

const scorecard: FitScorecard = {
  tracked: { keywords: 9, aiOnly: 2, manual: 1 },
  inbox: { passed: 45, tracked: 15 },
  newPerDay: 8.3
};

function mockFit(fit: TenderFitStatus, card: FitScorecard = scorecard) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body = String(url).includes('/api/fit/scorecard') ? card : { ai_fit: fit };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    })
  );
}

const renderCard = () => render(<FitCheckCard now={NOW} refreshKey="test" />);

describe('Today "Finding good fits" card', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows when the check last ran and the 30-day scorecard, with no warning when healthy', async () => {
    mockFit(status());
    renderCard();
    const card = await screen.findByTestId('today-fit');
    expect(await within(card).findByText(/^Fit check: last ran .+, 12 waiting$/)).toBeInTheDocument();
    expect(await within(card).findByText('9 found by keywords · 2 found only by AI · 1 added by hand')).toBeVisible();
    expect(within(card).getByText('75%')).toBeInTheDocument();
    expect(within(card).getByText('45 of 60 Track or Pass decisions were a Pass')).toBeInTheDocument();
    expect(within(card).getByText('8.3')).toBeInTheDocument();
    expect(within(card).getByText('Below target')).toBeInTheDocument();
    expect(within(card).queryByRole('status')).not.toBeInTheDocument();
  });

  it('warns when the check is not connected, and copes with no decisions yet', async () => {
    mockFit(status({ state: 'not_connected', lastRun: null }), {
      tracked: { keywords: 0, aiOnly: 0, manual: 0 },
      inbox: { passed: 0, tracked: 0 },
      newPerDay: 12
    });
    renderCard();
    expect(await screen.findByRole('status')).toHaveTextContent('not connected');
    expect(await screen.findByText('No Track or Pass decisions yet')).toBeInTheDocument();
    expect(screen.getByText('On target')).toBeInTheDocument();
  });

  it('warns after a failed run or a day without one while tenders wait', () => {
    const run = status().lastRun!;
    expect(fitCheckWarning(status({ lastRun: { ...run, error: 'The key was refused' } }), NOW)).toBe(
      'The last fit check failed: The key was refused'
    );
    const stale = status({ lastRun: { ...run, at: new Date(NOW - 25 * HOUR).toISOString() } });
    expect(fitCheckWarning(stale, NOW)).toContain('more than a day');
    expect(fitCheckWarning(status({ lastRun: null }), NOW)).toContain('more than a day');
    expect(fitCheckWarning({ ...stale, pending: 0 }, NOW)).toBeNull();
    expect(fitCheckWarning({ ...stale, state: 'off' }, NOW)).toBeNull();
    expect(fitCheckWarning(status(), NOW)).toBeNull();
  });
});
