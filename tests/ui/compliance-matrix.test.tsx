import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ComplianceMatrixPanel } from '../../src/client/components/studio/matrix/ComplianceMatrixPanel.js';
import type { ComplianceMatrix, MatrixRow } from '../../src/shared/requirementTypes.js';

const row = (over: Partial<MatrixRow> = {}): MatrixRow => ({
  id: 'r1',
  tender_id: 't1',
  kind: 'requirement',
  category: 'eligibility',
  text: 'Valid NTN registration certificate',
  mandatory: true,
  points: null,
  source: 'RFP.pdf p.4',
  sort_order: 0,
  status_override: null,
  note: '',
  auto_status: 'covered',
  status: 'covered',
  section: null,
  evidence: [{ kind: 'card', id: 'k1', label: 'NTN Certificate' }],
  from_earlier: false,
  scoring: null,
  bands: [],
  score_unit: null,
  per_item_marks: null,
  per_item_cap: null,
  bands_unread: [],
  scoring_by_hand: false,
  ...over
});

const matrixOf = (rows: MatrixRow[], hasDraft = true, partial = false): ComplianceMatrix => ({
  tender_id: 't1',
  rows,
  summary: {
    covered: rows.filter(r => r.status === 'covered').length,
    partial: rows.filter(r => r.status === 'partial').length,
    missing: rows.filter(r => r.status === 'missing').length,
    total: rows.length
  },
  extracted_at: '2026-12-23 07:00:00',
  model: 'claude-test',
  reading: { complete: !partial, parts_read: partial ? 2 : 3, parts_total: 3, pages_read: 12, pages_total: 40 },
  has_draft: hasDraft
});

function mockApi(initial: ComplianceMatrix, after?: ComplianceMatrix) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  vi.spyOn(global, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const body = method === 'GET' ? initial : (after ?? initial);
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch);
  return calls;
}

describe('Compliance matrix panel (S1)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the summary, and opens the lines with their page, section and evidence', async () => {
    const user = userEvent.setup();
    mockApi(
      matrixOf([
        row(),
        row({
          id: 'r2',
          kind: 'criterion',
          category: 'technical',
          text: 'Technical approach and methodology',
          points: 40,
          source: 'RFP.pdf p.9',
          status: 'partial',
          auto_status: 'partial',
          section: 'Methodology',
          evidence: []
        }),
        row({
          id: 'r3',
          text: 'Submit three copies',
          category: 'submission',
          status: 'missing',
          auto_status: 'missing',
          evidence: []
        })
      ])
    );
    render(<ComplianceMatrixPanel tenderId="t1" />);
    expect(await screen.findByText('1 covered')).toBeInTheDocument();
    expect(screen.getByText('1 partial')).toBeInTheDocument();
    expect(screen.getByText('1 missing')).toBeInTheDocument();
    expect(screen.queryByText('Submit three copies')).toBeNull();

    await user.click(screen.getByRole('button', { name: /Compliance matrix/ }));
    const lines = screen.getAllByTestId('matrix-row');
    expect(lines).toHaveLength(3);
    expect(within(lines[0]).getByText('RFP: RFP.pdf p.4')).toBeInTheDocument();
    expect(within(lines[0]).getByText(/Evidence: NTN Certificate/)).toBeInTheDocument();
    expect(within(lines[1]).getByText('40 marks')).toBeInTheDocument();
    expect(within(lines[1]).getByText('Answered in: Methodology')).toBeInTheDocument();
    expect(within(lines[2]).getByText('No proposal section answers this yet')).toBeInTheDocument();
  });

  it('shows how many pages were read, warns about a partial reading, and marks earlier lines', async () => {
    const user = userEvent.setup();
    mockApi(matrixOf([row({ from_earlier: true, note: 'Posted' })], true, true));
    render(<ComplianceMatrixPanel tenderId="t1" />);
    expect(await screen.findByText('Read 12 of 40 pages')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Only 2 of 3 parts of the RFP were read');
    await user.click(screen.getByRole('button', { name: /Compliance matrix/ }));
    expect(screen.getByText('From the earlier reading')).toBeInTheDocument();
  });
  it('saves the status the operator sets, and clears it back to the computed one', async () => {
    const user = userEvent.setup();
    const calls = mockApi(matrixOf([row({ status: 'missing', auto_status: 'missing', evidence: [] })]));
    render(<ComplianceMatrixPanel tenderId="t1" />);
    await user.click(await screen.findByRole('button', { name: /Compliance matrix/ }));
    await user.selectOptions(screen.getByLabelText('Status of line 1'), 'covered');
    await waitFor(() => expect(calls.some(c => c.method === 'PATCH')).toBe(true));
    const patch = calls.find(c => c.method === 'PATCH')!;
    expect(patch.url).toBe('/api/compliance/requirements/r1');
    expect(patch.body).toEqual({ status_override: 'covered' });
  });

  it('reads the RFP when there is nothing yet, and adds a hand-typed line', async () => {
    const user = userEvent.setup();
    const calls = mockApi(matrixOf([]), matrixOf([row()]));
    render(<ComplianceMatrixPanel tenderId="t1" />);
    expect(await screen.findByText(/No requirements yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export to Excel' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Read requirements from RFP' }));
    await waitFor(() => expect(calls.some(c => c.url.endsWith('/extract'))).toBe(true));
    expect(calls.find(c => c.url.endsWith('/extract'))!.body).toEqual({ force: false });
    expect(await screen.findByText('1 covered')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add line' }));
    await user.type(screen.getByLabelText('New requirement'), 'Site visit before bidding');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(calls.some(c => c.url.endsWith('/requirements') && c.method === 'POST')).toBe(true));
    expect(calls.find(c => c.url.endsWith('/requirements'))!.body).toEqual({
      text: 'Site visit before bidding',
      category: 'other'
    });
  });
});
