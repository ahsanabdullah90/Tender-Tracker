import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PriorityModelSection } from '../../src/client/components/sources/PriorityModelSection';
import { DEFAULT_PRIORITY_WEIGHTS, type PriorityModelStatus } from '../../src/shared/priorityModel';

const ACTIVE_MODEL: PriorityModelStatus = {
  enabled: true,
  active: true,
  confidence: 0.56,
  minSamples: 10,
  minPerClass: 3,
  totalDecisions: 28,
  positiveDecisions: 14,
  negativeDecisions: 14,
  cvAccuracy: 0.857,
  cvAuc: 0.912,
  trainedAt: '2026-12-12T08:00:00Z',
  resetAt: null,
  weights: { ...DEFAULT_PRIORITY_WEIGHTS, match: 0.68, time: 0.32, idealMinDays: 6, idealMaxDays: 18 },
  affinities: {
    tracks: { Solar: 4.5, Stationery: -3.2 },
    portals: { undp: 3.1 },
    organizations: {},
    keywords: {},
    valueSlope: 1.2
  },
  topBoosts: [{ kind: 'track', key: 'Solar', label: 'Solar', delta: 4.5, positives: 11, negatives: 1 }],
  topPenalties: [{ kind: 'track', key: 'Stationery', label: 'Stationery', delta: -3.2, positives: 1, negatives: 9 }]
};

describe('PriorityModelSection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('displays live ML status, learned weights, boosts/penalties, and supports toggling and reset', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    const onMessage = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as { enabled?: boolean; reset?: boolean };
      const next: PriorityModelStatus = body.reset
        ? {
            ...ACTIVE_MODEL,
            active: false,
            confidence: 0,
            totalDecisions: 0,
            positiveDecisions: 0,
            negativeDecisions: 0,
            topBoosts: [],
            topPenalties: []
          }
        : { ...ACTIVE_MODEL, enabled: body.enabled ?? true, active: body.enabled ?? true };
      return new Response(JSON.stringify(next), { status: 200 });
    });

    render(<PriorityModelSection initialModel={ACTIVE_MODEL} onChanged={onChanged} onMessage={onMessage} />);

    expect(screen.getByText(/Learning live \(56% confidence\)/)).toBeInTheDocument();
    expect(screen.getByText(/Hold-out AUC 91%/)).toBeInTheDocument();
    expect(screen.getByText(/Solar \+4.5/)).toBeInTheDocument();
    expect(screen.getByText(/Stationery -3.2/)).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: /Use learned priority ranking/ }));
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/system/priority-model',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ enabled: false }) })
    );
    expect(onChanged).toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /Reset learning/ }));
    expect(fetchSpy).toHaveBeenLastCalledWith(
      '/api/system/priority-model',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ reset: true }) })
    );
    expect(screen.getByText(/Collecting decisions \(0\/10\)/)).toBeInTheDocument();
  });
});
