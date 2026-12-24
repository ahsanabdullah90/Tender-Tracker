import { AlertsNavProvider } from '../../src/client/components/alerts/AlertsContext.js';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PipelineScreen } from '../../src/client/components/PipelineScreen.js';
import { bidValueSummary, winRate, computePipelineAnalytics } from '../../src/client/components/pipeline/pipelineModel';
import { EMPTY_OUTCOME_DETAILS } from '../../src/shared/bidOutcome.js';
import type { Tender } from '../../src/shared/types.js';
import { ToastProvider } from '../../src/client/ui/index.js';

describe('PipelineScreen component', () => {
  const samplePipelineTenders: Tender[] = [
    {
      id: 'tender-p1',
      canonical_id: 'tender-p1',
      portal_id: 'epads',
      portal_name: 'Federal PPRA',
      reference_no: 'REF-P1',
      title: 'National Data Center Storage Array Expansion',
      organization: 'National Information Technology Board',
      description: 'Supply of enterprise SAN storage',
      estimated_value: 'PKR 120,000,000',
      location: 'Islamabad',
      publish_date: '2026-05-01',
      closing_date: '2026-07-20T14:00:00+05:00',
      closing_date_formatted: '20-07-2026',
      direct_url: 'https://example.com/p1',
      secondary_sources: [],
      domain_tracks: ['Software & IT Services'],
      matched_keywords: ['storage'],
      match_score: 90,
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'Preparing Bid',
      status_notes: 'Drafting compliance sheet',
      is_bookmarked: 1,
      viewed: 1,
      created_at: '2026-05-01',
      updated_at: '2026-05-01'
    },
    {
      id: 'tender-p2-undated',
      canonical_id: 'tender-p2-undated',
      portal_id: 'epads',
      portal_name: 'Federal PPRA',
      reference_no: 'REF-P2',
      title: 'Undated Infrastructure Upgrade',
      organization: 'Gov Department',
      description: 'Consultancy',
      estimated_value: null,
      location: null,
      publish_date: '2026-05-01',
      closing_date: null,
      closing_date_formatted: 'Not Available',
      direct_url: 'https://example.com/p2',
      secondary_sources: [],
      domain_tracks: ['Software & IT Services'],
      matched_keywords: ['it'],
      match_score: 80,
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'Preparing Bid',
      status_notes: '',
      is_bookmarked: 0,
      viewed: 1,
      created_at: '2026-05-01',
      updated_at: '2026-05-01'
    },
    {
      id: 'tender-p3-current',
      canonical_id: 'tender-p3-current',
      portal_id: 'epads',
      portal_name: 'Federal PPRA',
      reference_no: 'REF-P3',
      title: 'Current Week Deadline Tender',
      organization: 'Gov Department',
      description: 'Hardware',
      estimated_value: null,
      location: null,
      publish_date: '2026-05-01',
      closing_date: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      closing_date_formatted: 'In 2 days',
      result_expected_date: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      direct_url: 'https://example.com/p3',
      secondary_sources: [],
      domain_tracks: ['Software & IT Services'],
      matched_keywords: ['it'],
      match_score: 80,
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'Under Review',
      status_notes: '',
      is_bookmarked: 0,
      viewed: 1,
      created_at: '2026-05-01',
      updated_at: '2026-05-01'
    },
    {
      id: 'tender-won',
      canonical_id: 'tender-won',
      portal_id: 'punjab_eproc',
      portal_name: 'Punjab PPRA',
      reference_no: 'REF-WON-1',
      title: 'School IT Lab Setup',
      organization: 'Punjab Education Department',
      description: 'Supply of 50 PCs',
      estimated_value: 'PKR 15,000,000',
      location: 'Lahore',
      publish_date: '2026-04-01',
      closing_date: '2026-05-01T14:00:00+05:00',
      closing_date_formatted: '01-05-2026',
      direct_url: 'https://example.com/won',
      secondary_sources: [],
      domain_tracks: ['Education & Learning'],
      matched_keywords: ['pcs'],
      match_score: 85,
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'Won',
      status_notes: 'PO received',
      is_bookmarked: 0,
      viewed: 1,
      created_at: '2026-04-01',
      updated_at: '2026-05-02'
    },
    {
      id: 'tender-p2',
      canonical_id: 'tender-p2',
      portal_id: 'epads',
      portal_name: 'Federal PPRA',
      reference_no: 'REF-P2',
      title: 'Secondary Data Center Rack Installation',
      organization: 'NITB',
      description: 'Rack mounting',
      estimated_value: 'PKR 10,000,000',
      location: 'Islamabad',
      publish_date: '2026-05-02',
      closing_date: '2026-08-10T14:00:00+05:00',
      closing_date_formatted: '10-08-2026',
      direct_url: 'https://example.com/p2',
      secondary_sources: [],
      domain_tracks: ['Software & IT Services'],
      matched_keywords: ['rack'],
      match_score: 75,
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'Preparing Bid',
      status_notes: 'Initial check',
      is_bookmarked: 0,
      viewed: 0,
      created_at: '2026-05-02',
      updated_at: '2026-05-02'
    }
  ];

  it('renders pipeline stage columns', () => {
    render(
      <PipelineScreen
        tenders={samplePipelineTenders}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    // One column per OneDrive stage folder; Won and Lost share Closed.
    for (const name of ['To Be Decided', 'Planned', 'In Progress', 'Submitted', 'Closed']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }

    expect(screen.getByText('National Data Center Storage Array Expansion')).toBeInTheDocument();
    expect(screen.getByText('School IT Lab Setup')).toBeInTheDocument();
  });

  it('switches between Board and Gantt views', async () => {
    const user = userEvent.setup();

    render(
      <PipelineScreen
        tenders={samplePipelineTenders}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    const ganttTab = screen.getByRole('tab', { name: /Gantt/ });
    await user.click(ganttTab);
    expect(ganttTab).toHaveAttribute('aria-selected', 'true');
  });

  it('opens tender detail slideover when tender card is clicked', async () => {
    const user = userEvent.setup();

    render(
      <PipelineScreen
        tenders={samplePipelineTenders}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    const card = screen.getByText('National Data Center Storage Array Expansion');
    await user.click(card);

    expect(screen.getByRole('dialog', { name: 'National Data Center Storage Array Expansion' })).toBeInTheDocument();
    expect(screen.getByText('Drafting compliance sheet')).toBeInTheDocument();
  });

  it('renders empty state when pipeline has no active tenders', () => {
    render(
      <PipelineScreen
        tenders={[]}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    expect(screen.getByText('No tenders in your pipeline')).toBeInTheDocument();
  });

  it('handles stage transitions and passing bid from slideover', async () => {
    const user = userEvent.setup();
    const handleStatusChange = vi.fn().mockResolvedValue(undefined);

    render(
      <PipelineScreen
        tenders={samplePipelineTenders}
        corrigenda={[]}
        onStatusChange={handleStatusChange}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
        focusId="tender-p1"
      />
    );

    // Detail slideover should already be open via focusId
    expect(screen.getByRole('dialog', { name: 'National Data Center Storage Array Expansion' })).toBeInTheDocument();

    // Click the "Submitted" stage button
    const submittedBtn = screen.getByRole('button', { name: 'Submitted' });
    await user.click(submittedBtn);
    expect(handleStatusChange).toHaveBeenCalledWith('tender-p1', 'Submitted');

    // Click "Pass" button
    const passBtn = screen.getByRole('button', { name: 'Pass' });
    await user.click(passBtn);
    // Pick a reason, then confirm pass in modal
    await user.click(screen.getByRole('button', { name: 'Not our field' }));
    const confirmBtn = screen.getByRole('button', { name: /Pass & Remove Files/i });
    await user.click(confirmBtn);
    expect(handleStatusChange).toHaveBeenCalledWith('tender-p1', 'Passed', { pass_reason: 'Not our field' });
  });

  it('offers Restore after a Pass in the shared toast and puts the bid back (CL-9)', async () => {
    const user = userEvent.setup();
    const handleStatusChange = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <PipelineScreen
          tenders={samplePipelineTenders}
          corrigenda={[]}
          onStatusChange={handleStatusChange}
          onSaveNotes={vi.fn()}
          onToggleBookmark={vi.fn()}
          onSetResultDate={vi.fn()}
          focusId="tender-p1"
        />
      </ToastProvider>
    );
    await user.click(screen.getByRole('button', { name: 'Pass' }));
    await user.click(screen.getByRole('button', { name: 'Other' }));
    await user.click(screen.getByRole('button', { name: /Pass & Remove Files/i }));
    const toast = await screen.findByTestId('toast');
    expect(toast).toHaveTextContent(/Restore within 2 minutes/);
    expect(toast).toHaveTextContent(samplePipelineTenders[0].title);
    expect(toast).not.toHaveTextContent(/^Passed\./);
    await user.click(within(toast).getByRole('button', { name: /^Restore to / }));
    expect(handleStatusChange).toHaveBeenLastCalledWith('tender-p1', samplePipelineTenders[0].pipeline_status);
  });

  it('counts closing within 7 days only for deadline stages, not Submitted (A4-2)', () => {
    const now = Date.now();
    const soon = new Date(now + 2 * 86_400_000).toISOString();
    const make = (id: string, status: Tender['pipeline_status']) =>
      ({ ...samplePipelineTenders[0], id, pipeline_status: status, closing_date: soon }) as Tender;
    const out = computePipelineAnalytics(
      [make('a', 'Planned'), make('b', 'Preparing Bid'), make('c', 'Submitted')],
      now
    );
    expect(out.closing7dCount).toBe(2);
  });

  it('saves the Gantt result date on blur or Enter, not on the first change (A4-6)', async () => {
    const onSetResultDate = vi.fn();
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <PipelineScreen
          tenders={samplePipelineTenders}
          corrigenda={[]}
          onStatusChange={vi.fn()}
          onSaveNotes={vi.fn()}
          onToggleBookmark={vi.fn()}
          onSetResultDate={onSetResultDate}
        />
      </ToastProvider>
    );
    await user.click(screen.getByRole('tab', { name: /Gantt/ }));
    await user.click(screen.getAllByRole('button', { name: /expected result date for/i })[0]);
    const input = document.querySelector('input[type=date]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '2026-12-31' } });
    expect(onSetResultDate).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onSetResultDate).toHaveBeenCalledTimes(1));
    expect(onSetResultDate.mock.calls[0][1]).toBe('2026-12-31');
  });
  it('toggles archived view, shows empty state, and reopens passed tender', async () => {
    const user = userEvent.setup();
    const handleStatusChange = vi.fn().mockResolvedValue(undefined);

    const tendersWithPassed: Tender[] = [
      ...samplePipelineTenders,
      {
        ...samplePipelineTenders[0],
        id: 'passed-1',
        title: 'Archived IT Tender',
        pipeline_status: 'Passed'
      }
    ];

    const { rerender } = render(
      <PipelineScreen
        tenders={tendersWithPassed}
        corrigenda={[]}
        onStatusChange={handleStatusChange}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    // Open archive drawer
    const archiveBtn = screen.getByRole('button', { name: /Passed and archived/ });
    await user.click(archiveBtn);

    expect(screen.getByText('Archived IT Tender')).toBeInTheDocument();

    // Click Reopen button
    const reopenBtn = screen.getByRole('button', { name: 'Reopen' });
    await user.click(reopenBtn);
    expect(handleStatusChange).toHaveBeenCalledWith('passed-1', 'New Opportunity');

    // Rerender with 0 passed tenders
    rerender(
      <PipelineScreen
        tenders={samplePipelineTenders}
        corrigenda={[]}
        onStatusChange={handleStatusChange}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    expect(screen.getByText('Nothing archived')).toBeInTheDocument();
  });

  it('renders Gantt timeline with dated and undated tenders and empty state', async () => {
    const user = userEvent.setup();

    const mixedTenders: Tender[] = [
      {
        ...samplePipelineTenders[0],
        result_expected_date: '2026-08-15'
      },
      {
        ...samplePipelineTenders[1],
        id: 'undated-gantt',
        title: 'Undated Gantt Opportunity',
        pipeline_status: 'Under Review',
        closing_date: null
      }
    ];

    const { rerender } = render(
      <PipelineScreen
        tenders={mixedTenders}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    const ganttTab = screen.getByRole('tab', { name: /Gantt/ });
    await user.click(ganttTab);

    expect(screen.getByText('Undated Gantt Opportunity')).toBeInTheDocument();
    expect(screen.getByText('No deadline stated')).toBeInTheDocument();

    // Empty active tenders in Gantt view
    rerender(
      <PipelineScreen
        tenders={[]}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    expect(screen.getByText('Nothing to chart yet')).toBeInTheDocument();
  });

  it('opens slideover from Gantt row and interacts with slideover detail controls', async () => {
    const user = userEvent.setup();
    const handleSetResultDate = vi.fn();
    const handleSaveNotes = vi.fn();
    const handleToggleBookmark = vi.fn();
    const openAlerts = vi.fn();
    const handleStatusChange = vi.fn();

    const corrLog = {
      id: 'corr-slide-1',
      tender_id: 'tender-p1',
      tender_title: 'National Data Center Storage Array Expansion',
      portal_name: 'Federal PPRA',
      organization: 'NITB',
      change_type: 'deadline_extension' as const,
      previous_value: '2026-06-01',
      new_value: '2026-07-20',
      detected_at: '2026-05-10',
      is_acknowledged: 0
    };

    render(
      <AlertsNavProvider pending={[corrLog]} openAlerts={openAlerts}>
        <PipelineScreen
          tenders={[{ ...samplePipelineTenders[0], pipeline_status: 'Submitted' }]}
          corrigenda={[corrLog]}
          onStatusChange={handleStatusChange}
          onSaveNotes={handleSaveNotes}
          onToggleBookmark={handleToggleBookmark}
          onSetResultDate={handleSetResultDate}
        />
      </AlertsNavProvider>
    );

    // Switch to Gantt
    const ganttTab = screen.getByRole('tab', { name: /Gantt/ });
    await user.click(ganttTab);

    // Click on tender button in Gantt row to open slideover
    const rowBtn = screen.getByText('National Data Center Storage Array Expansion');
    await user.click(rowBtn);

    // In the popup, Result expected (shown from Submitted on) saves once, on blur, not per keystroke
    const dateInput = screen.getByLabelText(/Result expected/i);
    fireEvent.change(dateInput, { target: { value: '2026-09-01' } });
    expect(handleSetResultDate).not.toHaveBeenCalled();
    fireEvent.blur(dateInput);
    expect(handleSetResultDate).toHaveBeenCalledTimes(1);
    expect(handleSetResultDate).toHaveBeenCalledWith('tender-p1', '2026-09-01');

    // The corrigendum is decided in Alerts
    await user.click(screen.getByRole('button', { name: 'Review in Alerts' }));
    expect(openAlerts).toHaveBeenCalledWith('tender-p1');

    // Test toggle bookmark
    const bookmarkBtn = screen.getByRole('button', { name: 'Remove bookmark' });
    await user.click(bookmarkBtn);
    expect(handleToggleBookmark).toHaveBeenCalledTimes(1);

    // Test save notes
    const notesInput = screen.getByPlaceholderText(/Bank guarantee/i);
    await user.type(notesInput, ' updated');
    notesInput.blur();
    expect(handleSaveNotes).toHaveBeenCalled();

    // Close slideover
    const closeBtn = screen.getByRole('button', { name: 'Close' });
    await user.click(closeBtn);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('sorts needs_review cards to the top, renders Review and provenance badges, and shows Pass as cancelled on corrigendum_cancelled (P1-3, P2-5)', async () => {
    const user = userEvent.setup();
    const handleStatusChange = vi.fn().mockResolvedValue(undefined);

    const flaggedCancelled: Tender = {
      ...samplePipelineTenders[0],
      id: 'tender-cancelled',
      title: 'Cancelled Solar Microgrid Project',
      closing_date: '2026-09-15T14:00:00+05:00',
      needs_review: 1,
      review_reason: 'corrigendum_cancelled',
      deadline_source: 'corrigendum_doc',
      deadline_confidence: 'high'
    };

    const earlierUnflagged: Tender = {
      ...samplePipelineTenders[0],
      id: 'tender-normal',
      title: 'Earlier Unflagged Project',
      closing_date: '2026-06-10T14:00:00+05:00',
      needs_review: 0
    };

    render(
      <PipelineScreen
        tenders={[earlierUnflagged, flaggedCancelled]}
        corrigenda={[]}
        onStatusChange={handleStatusChange}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    expect(screen.getByText('Check change')).toBeInTheDocument();
    expect(screen.getByText('Verified from corrigendum')).toBeInTheDocument();

    await user.click(screen.getByText('Cancelled Solar Microgrid Project'));
    const passAsCancelledBtn = screen.getByRole('button', { name: 'Pass as cancelled' });
    expect(passAsCancelledBtn).toBeInTheDocument();
    await user.click(passAsCancelledBtn);

    const confirmPassBtn = screen.getByRole('button', { name: /Pass & Remove Files/i });
    await user.click(confirmPassBtn);
    expect(handleStatusChange).toHaveBeenCalledWith('tender-cancelled', 'Passed', {
      pass_reason: 'Cancelled by client'
    });
  });

  it('displays Pipeline Analytics win rate and Export .ics link (3.4)', () => {
    const analyticsTenders: Tender[] = [
      { ...samplePipelineTenders[0], id: 'p-win-1', pipeline_status: 'Won', domain_tracks: ['Solar Energy'] },
      { ...samplePipelineTenders[0], id: 'p-pass-1', pipeline_status: 'Passed', domain_tracks: ['IT'] },
      { ...samplePipelineTenders[0], id: 'p-lost-1', pipeline_status: 'Lost', domain_tracks: ['IT'] },
      { ...samplePipelineTenders[0], id: 'p-sub-1', pipeline_status: 'Submitted', domain_tracks: ['Solar Energy'] }
    ];

    render(
      <PipelineScreen
        tenders={analyticsTenders}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    expect(screen.getByText('Win rate')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    // Win rate is Won / (Won + Lost); Passed tenders were never bids (3.1).
    expect(screen.getByText('1 won · 1 lost')).toBeInTheDocument();
    expect(screen.getByText('Solar Energy')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Export \.ics/i })).toHaveAttribute(
      'href',
      '/api/export/ics?scope=pipeline'
    );
  });

  it('shows a dash for win rate when no bid is won or lost, ignoring Passed (3.1)', () => {
    render(
      <PipelineScreen
        tenders={[
          { ...samplePipelineTenders[0], id: 'p-pass-1', pipeline_status: 'Passed' },
          { ...samplePipelineTenders[0], id: 'p-sub-1', pipeline_status: 'Submitted' }
        ]}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );
    expect(screen.getByTestId('win-rate')).toHaveTextContent('—');
    expect(screen.getByText('No results recorded yet')).toBeInTheDocument();
  });

  it('aggregates PKR bid values across Under Review, Preparing Bid, Submitted and Won (4.2)', () => {
    const base = samplePipelineTenders[0];
    const tenders: Tender[] = [
      { ...base, id: 'v-review', pipeline_status: 'Under Review', estimated_value: 'Rs. 2.5 Million' },
      { ...base, id: 'v-prep', pipeline_status: 'Preparing Bid', estimated_value: 'PKR 3 Crore' },
      { ...base, id: 'v-sub', pipeline_status: 'Submitted', estimated_value: 'USD 100,000' },
      { ...base, id: 'v-won', pipeline_status: 'Won', estimated_value: '15 Lac' },
      { ...base, id: 'v-none', pipeline_status: 'Preparing Bid', estimated_value: 'As per bidding documents' },
      { ...base, id: 'v-pass', pipeline_status: 'Passed', estimated_value: 'PKR 999,000,000' }
    ];

    render(
      <PipelineScreen
        tenders={tenders}
        usdToPkrRate={280}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );

    // Active = 2.5M + 30M + (100,000 × 280 = 28M) = 60.5M; Passed is excluded.
    expect(screen.getByTestId('active-pipeline-value')).toHaveTextContent('PKR 60.5M');
    expect(screen.getByTestId('submitted-value')).toHaveTextContent('PKR 28M');
    expect(screen.getByTestId('won-value')).toHaveTextContent('PKR 1.5M');
    expect(screen.getByTestId('value-coverage')).toHaveTextContent('4 of 5 bids valued');
    expect(screen.getByTestId('value-coverage')).toHaveTextContent(/approx/);
  });

  it('bidValueSummary shows a dash when no bid has a parseable value (4.2)', () => {
    expect(bidValueSummary([{ ...samplePipelineTenders[1], pipeline_status: 'Submitted' }]).valued).toBe(0);
  });

  it('winRate helper counts only Won and Lost', () => {
    const s = (pipeline_status: Tender['pipeline_status']) => ({ pipeline_status });
    expect(winRate([s('Won'), s('Passed'), s('Passed')]).percent).toBe(100);
    expect(winRate([s('Won'), s('Lost'), s('Lost')]).percent).toBe(33);
    expect(winRate([s('Submitted'), s('Passed')]).percent).toBeNull();
  });

  it('shows Lost tenders in the Closed column with a Lost chip', () => {
    render(
      <PipelineScreen
        tenders={[{ ...samplePipelineTenders[0], id: 'p-lost-1', title: 'Lost Bid Tender', pipeline_status: 'Lost' }]}
        corrigenda={[]}
        onStatusChange={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );
    const card = screen.getByRole('button', { name: /^Lost Bid Tender/ });
    expect(card).toHaveTextContent('Lost');
  });

  it('asks for confirmation before marking a bid as Lost (3.1)', async () => {
    const user = userEvent.setup();
    const onStatusChange = vi.fn().mockResolvedValue(undefined);
    render(
      <PipelineScreen
        tenders={[{ ...samplePipelineTenders[0], id: 'p-sub-9', title: 'Submitted Bid', pipeline_status: 'Submitted' }]}
        corrigenda={[]}
        onStatusChange={onStatusChange}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
        focusId="p-sub-9"
      />
    );
    await user.click(screen.getByRole('button', { name: 'Lost', pressed: false }));
    expect(onStatusChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'What was the result?' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Combined score (optional)'), '71.5');
    await user.type(screen.getByLabelText('Who won (optional)'), 'Example Consultants');
    await user.click(screen.getByRole('button', { name: 'Mark as lost' }));
    expect(onStatusChange).toHaveBeenCalledWith('p-sub-9', 'Lost', {
      outcome_details: {
        ...EMPTY_OUTCOME_DETAILS,
        combined_score: 71.5,
        combined_max: 100,
        winner: 'Example Consultants'
      }
    });
  });

  it('asks for the result from a Submitted card, and only there (EX-1b)', async () => {
    const user = userEvent.setup();
    const onStatusChange = vi.fn().mockResolvedValue(undefined);
    render(
      <PipelineScreen
        tenders={[
          { ...samplePipelineTenders[0], id: 'p-sub-10', title: 'Sent Bid', pipeline_status: 'Submitted' },
          { ...samplePipelineTenders[0], id: 'p-plan-10', title: 'Planned Bid', pipeline_status: 'Planned' }
        ]}
        corrigenda={[]}
        onStatusChange={onStatusChange}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onSetResultDate={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Record result' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancelled' }));
    await user.click(screen.getByRole('button', { name: 'Mark as cancelled' }));
    expect(onStatusChange).toHaveBeenCalledWith('p-sub-10', 'Cancelled', { outcome_details: EMPTY_OUTCOME_DETAILS });
  });

  describe('drag and drop and Move to… (3.2)', () => {
    const base = (id: string, title: string, pipeline_status: Tender['pipeline_status']): Tender => ({
      ...samplePipelineTenders[0],
      id,
      title,
      pipeline_status
    });
    const renderBoard = (onStatusChange = vi.fn().mockResolvedValue(undefined), tenders?: Tender[]) => {
      render(
        <ToastProvider>
          <PipelineScreen
            tenders={tenders ?? [base('dnd-1', 'Drag Me Tender', 'Under Review')]}
            corrigenda={[]}
            onStatusChange={onStatusChange}
            onSaveNotes={vi.fn()}
            onToggleBookmark={vi.fn()}
            onSetResultDate={vi.fn()}
          />
        </ToastProvider>
      );
      return onStatusChange;
    };
    const card = (title: string) =>
      screen.getAllByTestId('pipeline-card').find(c => c.textContent?.includes(title)) as HTMLElement;
    const drag = (title: string, target: HTMLElement) => {
      const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
      fireEvent.dragStart(card(title), { dataTransfer });
      fireEvent.dragOver(target, { dataTransfer });
      fireEvent.drop(target, { dataTransfer });
    };

    it('shows a drop hint in empty columns and counts in headers', () => {
      renderBoard();
      expect(screen.getAllByText('Drop a tender here').length).toBeGreaterThanOrEqual(3);
      expect(screen.getByLabelText('1 tenders')).toBeInTheDocument();
    });

    it('moves a card when dropped on another column and offers Undo', async () => {
      const onStatusChange = renderBoard();
      drag('Drag Me Tender', screen.getByTestId('drop-Submitted'));
      await waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('dnd-1', 'Submitted'));
      const toast = await screen.findByText('Moved to Submitted');
      const undo = within(toast.closest('[data-testid="toast"]') as HTMLElement).getByRole('button', { name: 'Undo' });
      fireEvent.click(undo);
      await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('dnd-1', 'Under Review'));
    });

    it('asks for confirmation when dropped on Lost or on the Passed archive', async () => {
      const onStatusChange = renderBoard();
      drag('Drag Me Tender', screen.getByTestId('drop-Lost'));
      expect(onStatusChange).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'What was the result?' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Keep as is' }));

      drag('Drag Me Tender', screen.getByTestId('drop-Passed'));
      expect(onStatusChange).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: /Pass this active bid/ })).toBeInTheDocument();
    });

    it('moves a card from its Move to… menu with the keyboard', async () => {
      const user = userEvent.setup();
      const onStatusChange = renderBoard();
      await user.click(screen.getByRole('button', { name: 'Move Drag Me Tender to…' }));
      const menu = screen.getByRole('menu');
      expect(within(menu).queryByRole('menuitem', { name: 'To Be Decided' })).toBeNull();
      await user.keyboard('{Enter}');
      expect(onStatusChange).toHaveBeenCalledWith('dnd-1', 'Planned');
    });

    it('moves a focused card to the next or previous stage with Alt+Arrow', async () => {
      const onStatusChange = renderBoard(vi.fn().mockResolvedValue(undefined), [
        base('dnd-2', 'Arrow Tender', 'Preparing Bid')
      ]);
      const btn = screen.getByRole('button', { name: /^Arrow Tender/ });
      fireEvent.keyDown(btn, { key: 'ArrowRight', altKey: true });
      await waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('dnd-2', 'Submitted'));
      fireEvent.keyDown(btn, { key: 'ArrowLeft', altKey: true });
      await waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('dnd-2', 'Planned'));
    });
  });

  describe('Gantt range and inline result date (3.3)', () => {
    const gantt = async (onSetResultDate = vi.fn()) => {
      const user = userEvent.setup();
      render(
        <PipelineScreen
          tenders={[
            { ...samplePipelineTenders[0], id: 'g-1', title: 'Gantt Row Tender', result_expected_date: null },
            {
              ...samplePipelineTenders[0],
              id: 'g-2',
              title: 'Gantt Won Tender',
              pipeline_status: 'Won',
              result_expected_date: null
            }
          ]}
          corrigenda={[]}
          onStatusChange={vi.fn()}
          onSaveNotes={vi.fn()}
          onToggleBookmark={vi.fn()}
          onSetResultDate={onSetResultDate}
        />
      );
      await user.click(screen.getByRole('tab', { name: /Gantt/ }));
      return user;
    };

    it('switches between 5, 8 and 12 week ranges and remembers the choice', async () => {
      localStorage.removeItem('tt_gantt_weeks');
      const user = await gantt();
      expect(screen.getAllByTestId('gantt-axis-label')).toHaveLength(5);
      expect(screen.getByRole('button', { name: '5 weeks' })).toHaveAttribute('aria-pressed', 'true');
      await user.click(screen.getByRole('button', { name: '12 weeks' }));
      expect(screen.getAllByTestId('gantt-axis-label')).toHaveLength(12);
      expect(localStorage.getItem('tt_gantt_weeks')).toBe('12');
      await user.click(screen.getByRole('button', { name: '8 weeks' }));
      expect(screen.getAllByTestId('gantt-axis-label')).toHaveLength(8);
      localStorage.removeItem('tt_gantt_weeks');
    });

    it('sets the expected result date from the row, without the old "not set" text', async () => {
      const onSetResultDate = vi.fn();
      const user = await gantt(onSetResultDate);
      expect(screen.queryByText('Result date not set')).toBeNull();
      // Decided bids have no result-date control.
      expect(screen.queryByRole('button', { name: /expected result date for Gantt Won Tender/ })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Set expected result date for Gantt Row Tender' }));
      const input = screen.getByLabelText('Expected result date for Gantt Row Tender');
      fireEvent.change(input, { target: { value: '2026-12-20' } });
      expect(onSetResultDate).not.toHaveBeenCalled();
      fireEvent.blur(input);
      expect(onSetResultDate).toHaveBeenCalledWith('g-1', '2026-12-20');
      expect(screen.queryByLabelText('Expected result date for Gantt Row Tender')).toBeNull();
    });
  });

  describe('Submitted / Won / Lost no-Pass rule and guarded Delete', () => {
    it('replaces Pass with Delete in the Move to… menu and slideover, and requires a warning reason + DELETE', async () => {
      const user = userEvent.setup();
      const onTenderDeleted = vi.fn();
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(JSON.stringify({ success: true, deleted: 1, id: 'p-won-1' }), { status: 200 }));

      try {
        render(
          <ToastProvider>
            <PipelineScreen
              tenders={[
                {
                  ...samplePipelineTenders[0],
                  id: 'p-sub-1',
                  title: 'Submitted Bid One',
                  pipeline_status: 'Submitted'
                },
                { ...samplePipelineTenders[0], id: 'p-won-1', title: 'Won Bid One', pipeline_status: 'Won' },
                { ...samplePipelineTenders[0], id: 'p-lost-1', title: 'Lost Bid One', pipeline_status: 'Lost' }
              ]}
              corrigenda={[]}
              onStatusChange={vi.fn().mockResolvedValue(undefined)}
              onSaveNotes={vi.fn()}
              onToggleBookmark={vi.fn()}
              onSetResultDate={vi.fn()}
              onTenderDeleted={onTenderDeleted}
            />
          </ToastProvider>
        );

        // Card Move to… menu for Submitted / Won / Lost hides Pass and offers Delete bid…
        for (const label of ['Move Submitted Bid One to…', 'Move Won Bid One to…', 'Move Lost Bid One to…']) {
          await user.click(screen.getByRole('button', { name: label }));
          const menu = screen.getByRole('menu');
          expect(within(menu).queryByRole('menuitem', { name: /Pass/ })).toBeNull();
          expect(within(menu).getByRole('menuitem', { name: /Delete bid/ })).toBeInTheDocument();
          await user.keyboard('{Escape}');
        }

        // Clicking Delete bid… from card menu opens the guarded modal
        await user.click(screen.getByRole('button', { name: 'Move Lost Bid One to…' }));
        await user.click(screen.getByRole('menuitem', { name: /Delete bid/ }));
        expect(screen.getByRole('dialog', { name: /Delete this tender permanently/ })).toBeInTheDocument();
        expect(screen.getByTestId('protected-bid-delete-guard')).toHaveTextContent(/cannot be moved to Passed/i);
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        // Opening Won card in slideover shows Delete instead of Pass and sends the reason on DELETE
        await user.click(screen.getByRole('button', { name: /^Won Bid One/ }));
        const dialog = screen.getByRole('dialog', { name: 'Won Bid One' });
        expect(within(dialog).queryByRole('button', { name: /^Pass$/ })).toBeNull();
        await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

        const deleteDialog = screen.getByRole('dialog', { name: /Delete this tender permanently/ });
        await user.type(within(deleteDialog).getByLabelText(/Reason for deleting/i), 'Duplicate entry');
        await user.type(within(deleteDialog).getByLabelText(/Type DELETE to confirm/i), 'DELETE');
        await user.click(within(deleteDialog).getByRole('button', { name: /Delete permanently/i }));

        await waitFor(() => expect(onTenderDeleted).toHaveBeenCalledWith('p-won-1'));
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/tenders/p-won-1',
          expect.objectContaining({
            method: 'DELETE',
            body: JSON.stringify({ reason: 'Duplicate entry' })
          })
        );
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('blocks dropping Submitted, Won, or Lost cards onto Passed and archived', async () => {
      const onStatusChange = vi.fn().mockResolvedValue(undefined);
      render(
        <ToastProvider>
          <PipelineScreen
            tenders={[
              {
                ...samplePipelineTenders[0],
                id: 'p-sub-drop',
                title: 'Submitted Drop Bid',
                pipeline_status: 'Submitted'
              }
            ]}
            corrigenda={[]}
            onStatusChange={onStatusChange}
            onSaveNotes={vi.fn()}
            onToggleBookmark={vi.fn()}
            onSetResultDate={vi.fn()}
          />
        </ToastProvider>
      );

      const cardEl = screen.getByTestId('pipeline-card');
      const dropPassed = screen.getByTestId('drop-Passed');
      const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
      fireEvent.dragStart(cardEl, { dataTransfer });
      fireEvent.dragOver(dropPassed, { dataTransfer });
      fireEvent.drop(dropPassed, { dataTransfer });

      expect(onStatusChange).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog', { name: /Pass this active bid/ })).toBeNull();
      expect(
        await screen.findByText("Submitted, Won, Lost and Cancelled bids can't be moved to Passed")
      ).toBeInTheDocument();
    });

    it('hydrates heavy tender fields from GET /api/tenders/:id when summaryList is enabled (CL-4)', async () => {
      const user = userEvent.setup();
      const summaryTender: Tender = {
        ...samplePipelineTenders[0],
        structured_summary: null,
        bid_brief: null,
        gap_report: null
      };
      const fullTender: Tender = {
        ...summaryTender,
        bid_brief: {
          bidSecurityAmount: 'PKR 500,000',
          tenderFee: 'PKR 2,000',
          requiredRegistrations: ['PEC C3'],
          requiredExperience: '3 years',
          deliverablesSummary: ['SAN array installation'],
          bidMethod: 'Single Stage - Two Envelope'
        }
      };
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === `/api/tenders/${summaryTender.id}`) {
          return new Response(JSON.stringify(fullTender), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      });

      try {
        render(
          <PipelineScreen
            tenders={[summaryTender]}
            summaryList
            corrigenda={[]}
            onStatusChange={vi.fn()}
            onSaveNotes={vi.fn()}
            onToggleBookmark={vi.fn()}
            onSetResultDate={vi.fn()}
          />
        );

        await user.click(screen.getByText('National Data Center Storage Array Expansion'));
        expect(await screen.findByText('PKR 500,000')).toBeInTheDocument();
        expect(fetchSpy).toHaveBeenCalledWith(
          `/api/tenders/${summaryTender.id}`,
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        );
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });
});
