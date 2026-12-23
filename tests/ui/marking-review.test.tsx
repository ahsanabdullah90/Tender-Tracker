import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MarkingReviewPanel } from '../../src/client/components/studio/review/MarkingReviewPanel.js';
import type { MarkingReviewState } from '../../src/shared/markingReviewTypes.js';

const review = {
  id: 'm1',
  tender_id: 't1',
  draft_label: 'Technical v2',
  model: 'claude-test',
  total_score: 58,
  total_max: 70,
  truncated: false,
  created_at: '2026-12-23T08:30:00Z',
  results: [
    {
      requirement_id: 'c1',
      text: 'Technical approach',
      max: 40,
      score: 28,
      lost: 'No quality plan.',
      add: 'Add a QA plan.'
    },
    { requirement_id: 'c2', text: 'Key personnel', max: 30, score: 30, lost: '', add: '' }
  ]
};

const stateOf = (over: Partial<MarkingReviewState> = {}): MarkingReviewState => ({
  tender_id: 't1',
  criteria_count: 2,
  criteria_marks: 70,
  has_draft: true,
  latest: null,
  current: false,
  history: [],
  ...over
});

function mockApi(initial: MarkingReviewState, after?: MarkingReviewState) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  vi.spyOn(global, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return { ok: true, status: 200, json: async () => (method === 'GET' ? initial : (after ?? initial)) } as Response;
  }) as typeof fetch);
  return calls;
}

describe('Marking-scheme review panel (S2)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('tells the operator what is missing before the draft can be scored', async () => {
    mockApi(stateOf({ criteria_count: 0, criteria_marks: 0 }));
    render(<MarkingReviewPanel tenderId="t1" />);
    expect(await screen.findByText(/No evaluation criteria with marks yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Score the draft' })).toBeDisabled();
  });

  it('scores the draft on click', async () => {
    const user = userEvent.setup();
    const calls = mockApi(stateOf(), stateOf({ latest: review, current: true }));
    render(<MarkingReviewPanel tenderId="t1" />);
    await user.click(await screen.findByRole('button', { name: 'Score the draft' }));
    await waitFor(() => expect(calls.some(c => c.method === 'POST')).toBe(true));
    expect(calls.find(c => c.method === 'POST')).toMatchObject({
      url: '/api/marking-review/tender/t1/run',
      body: { force: false }
    });
    expect(await screen.findByText('58 of 70 marks')).toBeInTheDocument();
  });

  it('shows marks per criterion with where marks are lost and what to add, and flags a stale review', async () => {
    const user = userEvent.setup();
    mockApi(
      stateOf({
        latest: review,
        current: false,
        history: [
          { id: 'm0', created_at: '2026-12-22 10:00:00', draft_label: 'Technical v1', total_score: 40, total_max: 70 }
        ]
      })
    );
    render(<MarkingReviewPanel tenderId="t1" />);
    expect(await screen.findByText('Draft or criteria changed since this review')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Score the new draft' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /Marking-scheme review/ }));
    const rows = screen.getAllByTestId('marking-row');
    expect(within(rows[0]).getByText('28 / 40')).toBeInTheDocument();
    expect(within(rows[0]).getByText('No quality plan.')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Add a QA plan.')).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/Marks lost/)).toBeNull();
    expect(screen.getByText(/Earlier reviews:/)).toHaveTextContent('Technical v1 40/70');
  });
});
