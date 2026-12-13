import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TenderFitSection } from '../../src/client/components/sources/TenderFitSection.js';
import type { TenderFitStatus } from '../../src/shared/tenderFit.js';

const status: TenderFitStatus = {
  state: 'ok',
  model: 'claude-haiku',
  engineLabel: 'Claude Haiku',
  runsNow: true,
  profile: 'We train teachers.',
  monthSpendUsd: 0.04,
  pending: 0,
  reviewCount: 2,
  offPeakNow: false,
  nextOffPeakLabel: null,
  lastRun: null
};

const suggestion = {
  text: 'We train teachers and supply labs.',
  reasons: ['You wanted three lab tenders'],
  created_at: '2026-12-13T10:00:00.000Z',
  based_on_decision_count: 6
};

/** Serves the suggestion until it is used or dismissed. */
function mockApi() {
  let pending: typeof suggestion | null = suggestion;
  let profile = status.profile;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    let body: unknown = { totalEvaluated: 0, falseNegatives: 0, falsePositives: 0, items: [], topSectors: [] };
    if (url.endsWith('/api/ai/fit/suggestion') && init?.method === 'POST') {
      profile = suggestion.text;
      pending = null;
      body = { ...status, profile, pending: 40 };
    } else if (url.endsWith('/suggestion/dismiss')) {
      pending = null;
      body = { suggestion: null };
    } else if (url.endsWith('/api/ai/fit/suggestion')) {
      body = { suggestion: pending };
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}

const onMessage = vi.fn();

function Card() {
  const [current, setCurrent] = useState(status);
  return <TenderFitSection status={current} onChange={setCurrent} onMessage={onMessage} />;
}

describe('Tender fit: suggested change', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    onMessage.mockReset();
  });

  it('shows the word changes and reasons, and saves them only on Use this', async () => {
    const user = userEvent.setup();
    const fetchSpy = mockApi();
    render(<Card />);

    const panel = await screen.findByTestId('fit-suggestion-panel');
    expect(within(panel).getByText('teachers and supply labs.').tagName).toBe('INS');
    expect(within(panel).getByText('teachers.').tagName).toBe('DEL');
    expect(within(panel).getByText('You wanted three lab tenders')).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    await user.click(within(panel).getByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(screen.getByDisplayValue(suggestion.text)).toBeInTheDocument());
    expect(screen.queryByTestId('fit-suggestion-panel')).toBeNull();
    expect(onMessage).toHaveBeenCalledWith('Line of work updated. 40 tenders will be scored again.');
  });

  it('cannot be used over unsaved typing, and can be dismissed', async () => {
    const user = userEvent.setup();
    mockApi();
    render(<Card />);

    const panel = await screen.findByTestId('fit-suggestion-panel');
    await user.type(screen.getByDisplayValue('We train teachers.'), ' More.');
    expect(within(panel).getByRole('button', { name: 'Use this' })).toBeDisabled();

    await user.click(within(panel).getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByTestId('fit-suggestion-panel')).toBeNull());
  });
});
