import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InboxScreen, asList } from '../../src/client/components/InboxScreen.js';
import type { Tender, DomainTrack } from '../../src/shared/types.js';

// jsdom cannot run pdf.js; the viewer only needs a load that never finishes here.
vi.mock('../../src/client/components/inbox/pdfDocument.js', () => ({
  openPdf: () => ({ promise: new Promise(() => undefined), destroy: () => undefined }),
  isRenderCancelled: () => false
}));

describe('InboxScreen component', () => {
  const sampleTracks: DomainTrack[] = [
    {
      id: 'track-1',
      name: 'Solar & Clean Energy',
      positive_keywords: ['solar'],
      negative_keywords: [],
      is_active: 1
    }
  ];

  const sampleTenders: Tender[] = [
    {
      id: 'tender-1',
      canonical_id: 'tender-1',
      portal_id: 'punjab_eproc',
      portal_name: 'Punjab PPRA',
      reference_no: 'REF-101',
      title: 'Solarization of District Headquarters Hospitals',
      organization: 'Specialized Healthcare Department',
      description: 'Turnkey solar PV system design, supply and installation',
      estimated_value: 'PKR 45,000,000',
      location: 'Lahore',
      publish_date: '2026-05-01',
      // Relative to now so the sample stays an open tender (closed ones are hidden by default)
      closing_date: new Date(Date.now() + 30 * 86400000).toISOString(),
      closing_date_formatted: '30-08-2026',
      direct_url: 'https://example.com/t1',
      secondary_sources: [],
      domain_tracks: ['Solar & Clean Energy'],
      matched_keywords: ['solar'],
      match_score: 95,
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'New Opportunity',
      status_notes: '',
      is_bookmarked: 0,
      viewed: 0,
      created_at: '2026-05-01',
      updated_at: '2026-05-01'
    }
  ];

  it('renders helper asList correctly with text or array', () => {
    expect(asList('["apple", "banana"]')).toEqual(['apple', 'banana']);
    expect(asList(['orange'])).toEqual(['orange']);
    expect(asList('invalid json')).toEqual([]);
    expect(asList(null)).toEqual([]);
  });

  it('renders tender list in inbox with reference number and title', () => {
    render(
      <InboxScreen
        tenders={sampleTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    expect(screen.getAllByText('Solarization of District Headquarters Hospitals').length).toBeGreaterThan(0);
    expect(screen.getByText('REF-101')).toBeInTheDocument();
    expect(screen.getAllByText(/Punjab PPRA/).length).toBeGreaterThan(0);
  });

  it('fires onSearchChange when typing in search input', async () => {
    const user = userEvent.setup();
    const handleSearchChange = vi.fn();

    render(
      <InboxScreen
        tenders={sampleTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={handleSearchChange}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    const input = screen.getByPlaceholderText(/Search/i);
    await user.type(input, 'Hospital');
    expect(handleSearchChange).toHaveBeenCalled();
  });

  it('moves tender to "Under Review" on Track this bid button click', async () => {
    const user = userEvent.setup();
    const handleStatusChange = vi.fn().mockResolvedValue(undefined);

    render(
      <InboxScreen
        tenders={sampleTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={handleStatusChange}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    const trackBtn = screen.getByRole('button', { name: /Track this bid/i });
    await user.click(trackBtn);
    expect(handleStatusChange).toHaveBeenCalledWith(
      'tender-1',
      'Under Review',
      expect.objectContaining({ source: expect.any(String) })
    );
  });

  it('moves tender to "Passed" on Pass button click', async () => {
    const user = userEvent.setup();
    const handleStatusChange = vi.fn().mockResolvedValue(undefined);

    render(
      <InboxScreen
        tenders={sampleTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={handleStatusChange}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    const passBtn = screen.getByRole('button', { name: /Pass/i });
    await user.click(passBtn);
    expect(handleStatusChange).toHaveBeenCalledWith(
      'tender-1',
      'Passed',
      expect.objectContaining({ source: expect.any(String) })
    );
  });

  it('renders empty state when there are no tenders in inbox', () => {
    render(
      <InboxScreen
        tenders={[]}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    expect(screen.getByText('Your Inbox is clear')).toBeInTheDocument();
  });

  it('uses the filter bar: switches domain, toggles flags, and changes sorting', async () => {
    const user = userEvent.setup();
    const handleSelectTrack = vi.fn();
    const handleToggleBookmarked = vi.fn();
    const handleToggleCorrigendum = vi.fn();

    render(
      <InboxScreen
        tenders={sampleTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={handleSelectTrack}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={handleToggleBookmarked}
        corrigendumOnly={false}
        onToggleCorrigendum={handleToggleCorrigendum}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    // Select a domain from the one Domain dropdown in the filter bar
    const domainSelect = screen.getByRole('combobox', { name: 'Domain' });
    await user.selectOptions(domainSelect, 'Solar & Clean Energy');
    expect(handleSelectTrack).toHaveBeenCalledWith('Solar & Clean Energy');

    // Toggle buttons replace the old checkboxes
    const bookmarkToggle = screen.getByRole('button', { name: 'Bookmarked' });
    expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(bookmarkToggle);
    expect(handleToggleBookmarked).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Amended' }));
    expect(handleToggleCorrigendum).toHaveBeenCalledTimes(1);

    // Sort lives in the "Sort:" popover; no domain select is duplicated there
    await user.click(screen.getByRole('button', { name: /^Sort: / }));
    expect(screen.getAllByRole('combobox', { name: 'Domain' })).toHaveLength(1);
    const sortSelect = screen.getByLabelText(/Sort by/i);
    await user.selectOptions(sortSelect, 'score');
    await user.selectOptions(sortSelect, 'newest');
  });

  it('renders undated tenders section and empty state when filtering', () => {
    const undatedTenders: Tender[] = [
      {
        ...sampleTenders[0],
        id: 'undated-1',
        title: 'Undated Tender Opportunity',
        closing_date: null,
        // Recently published: undated tenders older than 60 days count as closed and are hidden
        publish_date: new Date().toISOString().slice(0, 10)
      }
    ];

    const { rerender } = render(
      <InboxScreen
        tenders={undatedTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    expect(screen.getAllByText('No deadline stated').length).toBeGreaterThanOrEqual(1);

    // Rerender with active search filter and no results
    rerender(
      <InboxScreen
        tenders={[]}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery="nonexistent"
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    expect(screen.getByText('Nothing matches these filters')).toBeInTheDocument();
  });

  it('handles notes editing and saving on blur in detail view', async () => {
    const user = userEvent.setup();
    const handleSaveNotes = vi.fn().mockResolvedValue(undefined);
    const handleToggleBookmark = vi.fn();
    const handleAckCorrigendum = vi.fn();

    const tenderWithExtra: Tender = {
      ...sampleTenders[0],
      is_bookmarked: 1,
      cached_dossiers: [
        {
          label: 'Tender RFP',
          localPath: 'rfp.pdf',
          originalUrl: 'http://example.com/rfp.pdf',
          mimeType: 'application/pdf',
          sha256: 'abc'
        }
      ],
      secondary_sources: [
        {
          portalName: 'Federal PPRA',
          directUrl: 'http://ppra.gov.pk',
          discoveredAt: '2026-05-01'
        }
      ]
    };

    const corrigenda = [
      {
        id: 'corr-1',
        tender_id: tenderWithExtra.id,
        change_type: 'deadline_extension' as const,
        previous_value: '2026-05-10',
        new_value: '2026-05-20',
        is_acknowledged: 0,
        detected_at: '2026-05-02'
      }
    ];

    render(
      <InboxScreen
        tenders={[tenderWithExtra]}
        tracks={sampleTracks}
        corrigenda={corrigenda}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={handleAckCorrigendum}
        onSaveNotes={handleSaveNotes}
        onToggleBookmark={handleToggleBookmark}
      />
    );

    expect(screen.getByText('This tender was amended')).toBeInTheDocument();
    expect(screen.getByText('Tender RFP')).toBeInTheDocument();
    expect(screen.getByText('Federal PPRA')).toBeInTheDocument();

    // Acknowledge amendment
    const ackBtn = screen.getByRole('button', { name: 'Got it' });
    await user.click(ackBtn);
    expect(handleAckCorrigendum).toHaveBeenCalledWith('corr-1');

    // Toggle bookmark
    const starBtn = screen.getByRole('button', { name: 'Remove bookmark' });
    await user.click(starBtn);
    expect(handleToggleBookmark).toHaveBeenCalledTimes(1);

    // Edit notes and blur
    const notesArea = screen.getByPlaceholderText(/Bank guarantee, partner contacts/i);
    await user.type(notesArea, 'Urgent follow-up needed');
    notesArea.blur();
    expect(handleSaveNotes).toHaveBeenCalledWith(tenderWithExtra.id, 'Urgent follow-up needed');
  });

  it('handles note saving failure gracefully', async () => {
    const user = userEvent.setup();
    const handleSaveNotesReject = vi.fn().mockRejectedValue(new Error('Network error'));

    render(
      <InboxScreen
        tenders={[sampleTenders[0]]}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={handleSaveNotesReject}
        onToggleBookmark={vi.fn()}
      />
    );

    const notesArea = screen.getByPlaceholderText(/Bank guarantee, partner contacts/i);
    await user.type(notesArea, 'Note that fails to save');
    notesArea.blur();

    expect(handleSaveNotesReject).toHaveBeenCalled();
  });

  it('selects tender on row click and supports ArrowDown / ArrowUp keyboard navigation', async () => {
    const user = userEvent.setup();
    const twoTenders: Tender[] = [
      { ...sampleTenders[0], id: 'tender-row-1', title: 'First Tender Alpha' },
      { ...sampleTenders[0], id: 'tender-row-2', title: 'Second Tender Beta' }
    ];

    render(
      <InboxScreen
        tenders={twoTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    // Click second tender
    const secondRow = screen.getByText('Second Tender Beta');
    await user.click(secondRow);
    const rowEl = (id: string) => document.querySelector(`[data-tender-id="${id}"]`);
    await waitFor(() => expect(rowEl('tender-row-2')).toHaveAttribute('aria-current', 'true'));

    // Keyboard ArrowUp moves to first
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    });
    await waitFor(() => expect(rowEl('tender-row-1')).toHaveAttribute('aria-current', 'true'));
    // Keyboard ArrowDown moves to second
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    });
    await waitFor(() => expect(rowEl('tender-row-2')).toHaveAttribute('aria-current', 'true'));

    // Non-arrow key does nothing
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(rowEl('tender-row-2')).toHaveAttribute('aria-current', 'true');

    // Target inside input ignored
    const searchInput = screen.getByPlaceholderText('Search tenders');
    searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });

  it('handles urgency sorting with past deadlines and single-item action clearing selection', async () => {
    const user = userEvent.setup();
    const handleStatusChange = vi.fn();
    const pastAndFutureTenders: Tender[] = [
      {
        ...sampleTenders[0],
        id: 't-past',
        title: 'Past Tender',
        closing_date: new Date(Date.now() - 3600000).toISOString()
      },
      {
        ...sampleTenders[0],
        id: 't-future',
        title: 'Future Tender',
        closing_date: new Date(Date.now() + 7200000).toISOString()
      }
    ];

    const { rerender } = render(
      <InboxScreen
        tenders={pastAndFutureTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={true}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={true}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={handleStatusChange}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    // Open the Sort popover and switch sort to urgency
    await user.click(screen.getByRole('button', { name: /^Sort: / }));
    const sortSelect = screen.getByRole('combobox', { name: 'Sort by' });
    await user.selectOptions(sortSelect, 'urgency');

    // Now test single-item action setting selectedId to null
    rerender(
      <InboxScreen
        tenders={[pastAndFutureTenders[0]]}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={handleStatusChange}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    // A closed tender is hidden even when it is the only one; the empty state offers to show it
    expect(screen.queryByText('Past Tender')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Show closed$/i }));

    const passBtn = screen.getByRole('button', { name: /Pass/i });
    await user.click(passBtn);
    expect(handleStatusChange).toHaveBeenCalledWith(
      't-past',
      'Passed',
      expect.objectContaining({ source: expect.any(String) })
    );
  });

  it('supports AI extraction, inline detail editing, inline image/PDF preview, and manual tender creation', async () => {
    const user = userEvent.setup();
    const onTenderUpdated = vi.fn();
    const onTenderCreated = vi.fn();

    const tenderWithMedia: Tender = {
      ...sampleTenders[0],
      description: '',
      cached_dossiers: [
        {
          label: 'Notice Image',
          localPath: '/api/dossiers/tender-1/notice.png',
          originalUrl: 'manual://notice.png',
          mimeType: 'image/png',
          sha256: 'img123'
        },
        {
          label: 'Bidding Document PDF',
          localPath: '/api/dossiers/tender-1/bid.pdf',
          originalUrl: 'manual://bid.pdf',
          mimeType: 'application/pdf',
          sha256: 'pdf123'
        }
      ]
    };

    const fetchSpy = vi
      .spyOn(global, 'fetch')
      // 1. Refresh tender response
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          message: 'Tender information refreshed from portal.',
          tender: { ...tenderWithMedia, description: '• Scope: Refreshed from portal' }
        })
      } as any)
      // 2. Extract with AI response
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          message: 'Tender summary extracted with AI.',
          tender: { ...tenderWithMedia, description: '• Scope: 500kW Solar PV\n• Eligibility: PEC C3' }
        })
      } as any)
      // 3. Edit details PATCH response
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          tender: { ...tenderWithMedia, title: 'Edited Solar Tender', description: '• Scope: Updated manually' }
        })
      } as any)
      // 4. Create manual tender POST response
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          tender: { ...sampleTenders[0], id: 'manual-new-1', title: 'Manual Hospital Generator Tender' }
        })
      } as any);

    render(
      <InboxScreen
        tenders={[tenderWithMedia]}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onTenderUpdated={onTenderUpdated}
        onTenderCreated={onTenderCreated}
      />
    );

    // Honest fallback message when description is empty
    expect(screen.getByText(/No detailed scope was provided on the portal listing page/i)).toBeInTheDocument();

    // Inline image preview is rendered
    expect(screen.getByAltText('Notice Image')).toBeInTheDocument();

    // Preview opens the large document viewer, and closes again
    await user.click(screen.getByRole('button', { name: 'Preview Bidding Document PDF' }));
    expect(await screen.findByRole('dialog', { name: 'Bidding Document PDF' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close preview' }));
    expect(screen.queryByRole('dialog', { name: 'Bidding Document PDF' })).not.toBeInTheDocument();

    // Click Refresh info
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const refreshBtn = screen.getByRole('menuitem', { name: /Refresh info/i });
    await user.click(refreshBtn);
    expect(onTenderUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ description: '• Scope: Refreshed from portal' })
    );

    // Trigger Extract with AI
    const aiBtn = screen.getByRole('button', { name: /Extract with AI/i });
    await user.click(aiBtn);
    expect(onTenderUpdated).toHaveBeenCalledTimes(2);

    // Open inline Edit details form and save
    const editBtn = screen.getByRole('button', { name: /Edit details/i });
    await user.click(editBtn);
    const saveEditBtn = screen.getByRole('button', { name: /Save changes/i });
    await user.click(saveEditBtn);
    expect(onTenderUpdated).toHaveBeenCalledTimes(3);

    // Open Add tender modal and create a manual tender
    const addTenderBtn = screen.getByRole('button', { name: /Add tender/i });
    await user.click(addTenderBtn);
    const titleInput = screen.getByPlaceholderText(/Procurement of Solar PV System/i);
    await user.type(titleInput, 'Manual Hospital Generator Tender');
    const createBtn = screen.getByRole('button', { name: /Create tender/i });
    await user.click(createBtn);
    expect(onTenderCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'manual-new-1' }));

    fetchSpy.mockRestore();
  });

  it('supports single-key triage shortcuts: t, p, b, o, and / to search', async () => {
    const handleStatusChange = vi.fn().mockResolvedValue(undefined);
    const handleToggleBookmark = vi.fn();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    render(
      <InboxScreen
        tenders={sampleTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={handleStatusChange}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={handleToggleBookmark}
      />
    );

    // Press 'b' to toggle bookmark
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
    expect(handleToggleBookmark).toHaveBeenCalledWith('tender-1');

    // Press 'o' to open direct_url
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o' }));
    expect(openSpy).toHaveBeenCalledWith('https://example.com/t1', '_blank', 'noopener,noreferrer');

    // Press 't' to track
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
    expect(handleStatusChange).toHaveBeenCalledWith(
      'tender-1',
      'Under Review',
      expect.objectContaining({ source: expect.any(String) })
    );

    // Press '/' to focus search input
    const searchInput = screen.getByPlaceholderText(/Search tenders/i);
    const focusSpy = vi.spyOn(searchInput, 'focus');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/' }));
    expect(focusSpy).toHaveBeenCalled();

    openSpy.mockRestore();
  });

  it('renders Undo toast bar after Pass action and restores status on Undo click', async () => {
    const user = userEvent.setup();
    const handleStatusChange = vi.fn().mockResolvedValue(undefined);

    render(
      <InboxScreen
        tenders={sampleTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={handleStatusChange}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    const passBtn = screen.getByRole('button', { name: /Pass/i });
    await user.click(passBtn);
    expect(handleStatusChange).toHaveBeenCalledWith(
      'tender-1',
      'Passed',
      expect.objectContaining({ source: expect.any(String) })
    );

    // Undo toast should appear
    const undoToast = screen.getByRole('status');
    expect(undoToast).toHaveTextContent(/Moved to Passed/i);

    const undoBtn = screen.getByRole('button', { name: /^Undo$/i });
    await user.click(undoBtn);
    expect(handleStatusChange).toHaveBeenCalledWith(
      'tender-1',
      'New Opportunity',
      expect.objectContaining({ source: expect.any(String) })
    );
  });

  it('renders removable filter chips, Export CSV, and Copy summary', async () => {
    const user = userEvent.setup();
    const handleSelectTrack = vi.fn();
    const handleToggleBookmarked = vi.fn();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      writable: true,
      configurable: true
    });

    render(
      <InboxScreen
        tenders={sampleTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="Solar & Clean Energy"
        onSelectTrack={handleSelectTrack}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={true}
        onToggleBookmarked={handleToggleBookmarked}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    // 1. Removable domain chip
    await user.click(screen.getByRole('button', { name: 'Remove filter Domain: Solar & Clean Energy' }));
    expect(handleSelectTrack).toHaveBeenCalledWith('All');

    // 2. Active Bookmarked toggle shows pressed and turns off on click
    const bookmarkedToggle = screen.getByRole('button', { name: 'Bookmarked' });
    expect(bookmarkedToggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(bookmarkedToggle);
    expect(handleToggleBookmarked).toHaveBeenCalled();

    // 3. Export CSV link
    const exportCsvLink = screen.getByTitle(/Export filtered Inbox tenders to CSV/i);
    expect(exportCsvLink).toHaveAttribute('href', expect.stringContaining('/api/export/csv?scope=inbox'));

    // 4. Copy summary
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const copySummaryBtn = screen.getByRole('menuitem', { name: /Copy summary/i });
    await user.click(copySummaryBtn);
    expect(writeTextMock).toHaveBeenCalledWith(
      expect.stringContaining('Solarization of District Headquarters Hospitals')
    );
    expect(screen.getByText('Copied!')).toBeInTheDocument();
  });

  it('renders Archive expired button when past tenders exist and sweeps them to Passed', async () => {
    const user = userEvent.setup();
    const handleStatusChange = vi.fn().mockResolvedValue(undefined);
    const expiredTender: Tender = {
      ...sampleTenders[0],
      id: 'tender-expired-1',
      title: 'Expired Tender',
      closing_date: new Date(Date.now() - 86400000).toISOString()
    };

    render(
      <InboxScreen
        tenders={[expiredTender]}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={handleStatusChange}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    // Hidden by default (Phase 0.2): revealed only on request
    expect(screen.getByText('Your Inbox is clear')).toBeInTheDocument();
    expect(screen.getByText(/1 closed tender\(s\) are hidden/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Show closed$/i }));

    const archiveBtn = screen.getByRole('button', { name: /Archive expired \(1\)/i });
    await user.click(archiveBtn);
    // Phase 1: bulk archive now asks for confirmation first.
    expect(handleStatusChange).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Archive 1 expired tender?' });
    await user.click(within(dialog).getByRole('button', { name: 'Move to Passed' }));
    expect(handleStatusChange).toHaveBeenCalledWith(
      'tender-expired-1',
      'Passed',
      expect.objectContaining({ source: expect.any(String) })
    );
  });

  it('hides expired tenders alongside open ones and keeps bookmarked expired tenders visible', () => {
    const open: Tender = { ...sampleTenders[0], id: 't-open', title: 'Open Solar Tender' };
    const expired: Tender = {
      ...sampleTenders[0],
      id: 't-closed',
      title: 'Closed Solar Tender',
      closing_date: new Date(Date.now() - 3600000).toISOString()
    };
    const bookmarkedExpired: Tender = {
      ...expired,
      id: 't-closed-bm',
      title: 'Bookmarked Closed Tender',
      is_bookmarked: 1
    };

    render(
      <InboxScreen
        tenders={[open, expired, bookmarkedExpired]}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
      />
    );

    expect(screen.getAllByText('Open Solar Tender').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Bookmarked Closed Tender').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Closed Solar Tender')).not.toBeInTheDocument();
    expect(screen.getByText(/closed tender\(s\) hidden/)).toBeInTheDocument();
  });

  it('removes the tender from the list when the server reports it auto-expired', async () => {
    const user = userEvent.setup();
    const onTenderDeleted = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        expired: true,
        id: 'tender-1',
        message: 'Deadline has passed: tender removed from the Inbox.'
      })
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <InboxScreen
        tenders={sampleTenders}
        tracks={sampleTracks}
        corrigenda={[]}
        selectedTrack="All"
        onSelectTrack={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        bookmarkedOnly={false}
        onToggleBookmarked={vi.fn()}
        corrigendumOnly={false}
        onToggleCorrigendum={vi.fn()}
        onStatusChange={vi.fn()}
        onAcknowledgeCorrigendum={vi.fn()}
        onSaveNotes={vi.fn()}
        onToggleBookmark={vi.fn()}
        onTenderDeleted={onTenderDeleted}
      />
    );

    await user.click(screen.getAllByText('Solarization of District Headquarters Hospitals')[0]);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: /Fetch documents/i }));

    expect(fetchMock).toHaveBeenCalledWith('/api/tenders/tender-1/fetch-documents', { method: 'POST' });
    expect(onTenderDeleted).toHaveBeenCalledWith('tender-1');
    expect(screen.queryByText('Solarization of District Headquarters Hospitals')).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  describe('Phase 4: provenance badges, review and document retry', () => {
    const baseProps = {
      tracks: sampleTracks,
      corrigenda: [],
      selectedTrack: 'All',
      onSelectTrack: vi.fn(),
      searchQuery: '',
      onSearchChange: vi.fn(),
      bookmarkedOnly: false,
      onToggleBookmarked: vi.fn(),
      corrigendumOnly: false,
      onToggleCorrigendum: vi.fn(),
      onStatusChange: vi.fn(),
      onAcknowledgeCorrigendum: vi.fn(),
      onSaveNotes: vi.fn(),
      onToggleBookmark: vi.fn()
    };

    it('labels where each deadline came from', async () => {
      const { deadlineProvenance } = await import('../../src/client/components/InboxScreen.js');
      expect(
        deadlineProvenance({
          closing_date: '2026-12-01T09:00:00Z',
          deadline_source: 'primary_doc',
          deadline_confidence: 'high'
        }).label
      ).toBe('Document verified');
      expect(
        deadlineProvenance({
          closing_date: '2026-12-01T09:00:00Z',
          deadline_source: 'corrigendum_doc',
          deadline_confidence: 'high'
        }).label
      ).toBe('Verified from corrigendum');
      expect(
        deadlineProvenance({
          closing_date: '2026-12-01T09:00:00Z',
          deadline_source: 'primary_doc',
          deadline_confidence: 'medium'
        }).tone
      ).toBe('warn');
      expect(
        deadlineProvenance({
          closing_date: '2026-12-01T09:00:00Z',
          deadline_source: 'html_row',
          deadline_confidence: null
        }).label
      ).toBe('Portal listing');
      expect(deadlineProvenance({ closing_date: null, deadline_source: null, deadline_confidence: null }).label).toBe(
        'No deadline · Portal HTML only'
      );
    });

    it('turns review reasons into sentences', async () => {
      const { humanReviewReason } = await import('../../src/client/components/InboxScreen.js');
      expect(humanReviewReason('deadline_moved_earlier: 15 Dec 2026 → 05 Dec 2026')).toBe(
        'A corrigendum moved the deadline earlier (15 Dec 2026 → 05 Dec 2026).'
      );
      expect(humanReviewReason('corrigendum_cancelled: x')).toMatch(/cancelled or withdrawn/);
      expect(humanReviewReason(null)).toBe('Please check this tender.');
    });

    it('shows the provenance badge and "No deadline stated" in the detail pane', async () => {
      const user = userEvent.setup();
      const undated: Tender = {
        ...sampleTenders[0],
        closing_date: null,
        closing_date_formatted: 'Not Available',
        publish_date: new Date().toISOString().slice(0, 10)
      };
      render(<InboxScreen {...baseProps} tenders={[undated]} />);
      await user.click(screen.getAllByText(undated.title)[0]);
      expect(screen.getAllByText('No deadline stated').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByTestId('deadline-provenance')).toHaveTextContent('No deadline · Portal HTML only');
    });

    it('flagged tenders come first, stay visible even when past, and can be confirmed', async () => {
      const user = userEvent.setup();
      const open: Tender = { ...sampleTenders[0], id: 't-open', title: 'Open Solar Tender' };
      const flagged: Tender = {
        ...sampleTenders[0],
        id: 't-flag',
        title: 'Flagged Solar Tender',
        closing_date: new Date(Date.now() - 3600000).toISOString(),
        needs_review: 1,
        review_reason: 'deadline_moved_earlier: 15 Dec 2026 → 05 Nov 2026',
        deadline_source: 'corrigendum_doc',
        deadline_confidence: 'high'
      };
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, tender: { ...flagged, needs_review: 0, review_reason: null } })
      });
      vi.stubGlobal('fetch', fetchMock);

      const { container } = render(<InboxScreen {...baseProps} tenders={[open, flagged]} />);
      const rows = Array.from(container.querySelectorAll('[data-tender-id]')).map(el =>
        el.getAttribute('data-tender-id')
      );
      expect(rows[0]).toBe('t-flag');
      expect(screen.getAllByText('Review').length).toBeGreaterThanOrEqual(1);

      await user.click(screen.getAllByText('Flagged Solar Tender')[0]);
      expect(screen.getByRole('alert')).toHaveTextContent('A corrigendum moved the deadline earlier');
      await user.click(screen.getByRole('button', { name: 'Confirm' }));
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/tenders/t-flag/review',
        expect.objectContaining({ method: 'PATCH' })
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      vi.unstubAllGlobals();
    });

    it('shows background fetching and a retry action for failed documents', async () => {
      const user = userEvent.setup();
      const failed: Tender = { ...sampleTenders[0], doc_fetch_status: 'failed' };
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          requeued: 1,
          tender: { ...failed, doc_fetch_status: 'pending' },
          message: 'Retrying 1 document(s) in the background.'
        })
      });
      vi.stubGlobal('fetch', fetchMock);

      render(<InboxScreen {...baseProps} tenders={[failed]} />);
      await user.click(screen.getAllByText(failed.title)[0]);
      await user.click(screen.getByRole('button', { name: 'More actions' }));
      await user.click(screen.getByRole('menuitem', { name: /Retry document fetch/i }));
      expect(fetchMock).toHaveBeenCalledWith('/api/tenders/tender-1/retry-documents', { method: 'POST' });
      expect(screen.getByText(/Fetching documents in the background/)).toBeInTheDocument();
      vi.unstubAllGlobals();
    });

    it('Plan A & B: filters Inbox by Closing <=48h toggle and renders collapsible Go / No-Go Bid Brief', async () => {
      const user = userEvent.setup();
      const urgentTender: Tender = {
        ...sampleTenders[0],
        id: 't-urg-ui',
        title: 'Urgent School Solar Tender',
        closing_date: new Date(Date.now() + 18 * 3600000).toISOString(),
        bid_brief: {
          bidSecurityAmount: '2% CDR',
          tenderFee: 'PKR 3,000',
          requiredRegistrations: ['PEC C5', 'NTN'],
          requiredExperience: '3 years school solarization',
          deliverablesSummary: ['10kW rooftop PV', '2-year warranty'],
          bidMethod: 'Single Stage – Two Envelope'
        }
      };
      const laterTender: Tender = {
        ...sampleTenders[0],
        id: 't-later-ui',
        title: 'Later Textbook Printing Tender',
        closing_date: new Date(Date.now() + 14 * 86400000).toISOString(),
        bid_brief: null
      };

      const { container } = render(<InboxScreen {...baseProps} tenders={[urgentTender, laterTender]} />);

      // Closing <=48h toggle filters list to urgent item only
      const urgentBtn = screen.getByRole('button', { name: /Closing (?:≤|<=)48h/i });
      expect(urgentBtn).toHaveTextContent('(1)');
      await user.click(urgentBtn);

      const visibleIds = Array.from(container.querySelectorAll('[data-tender-id]')).map(el =>
        el.getAttribute('data-tender-id')
      );
      expect(visibleIds).toEqual(['t-urg-ui']);

      // Go / No-Go Bid Brief card renders structured qualification fields
      await user.click(screen.getAllByText('Urgent School Solar Tender')[0]);
      expect(screen.getByText(/Go \/ No-Go Bid Brief/i)).toBeInTheDocument();
      expect(screen.getByText('2% CDR')).toBeInTheDocument();
      expect(screen.getByText('PEC C5')).toBeInTheDocument();
      expect(screen.getByText(/10kW rooftop PV/)).toBeInTheDocument();
    });

    it('auto-fetches documents once when opening a tender with attachment_urls and preserves unsaved notes on SSE refresh', async () => {
      const user = userEvent.setup();
      const onTenderUpdated = vi.fn();
      const tenderWithAttachments: Tender = {
        ...sampleTenders[0],
        id: 't-autofetch-1',
        title: 'PEIMA School Rehabilitation',
        attachment_urls: ['https://eproc.punjab.gov.pk/BiddingDocuments/258280.pdf'],
        cached_dossiers: [],
        doc_fetch_status: 'pending'
      };
      const updatedTender: Tender = {
        ...tenderWithAttachments,
        doc_fetch_status: 'complete',
        cached_dossiers: [
          {
            label: 'Bidding Document',
            localPath: '/api/dossiers/t-autofetch-1/doc.pdf',
            originalUrl: 'https://eproc.punjab.gov.pk/BiddingDocuments/258280.pdf',
            mimeType: 'application/pdf',
            sha256: 'sha123'
          }
        ]
      };

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          tender: updatedTender,
          dossiers: updatedTender.cached_dossiers,
          newlyFetched: 1
        })
      });
      vi.stubGlobal('fetch', fetchMock);

      try {
        const { rerender } = render(
          <InboxScreen {...baseProps} tenders={[tenderWithAttachments]} onTenderUpdated={onTenderUpdated} />
        );

        await waitFor(() => {
          expect(fetchMock).toHaveBeenCalledWith(
            '/api/tenders/t-autofetch-1/fetch-documents',
            expect.objectContaining({
              method: 'POST',
              body: JSON.stringify({ forceRefresh: false })
            })
          );
        });
        await waitFor(() => {
          expect(onTenderUpdated).toHaveBeenCalledWith(updatedTender);
        });

        // Type unsaved notes and simulate parent SSE refresh for the same tender
        const notesArea = screen.getByPlaceholderText(/Bank guarantee/i);
        await user.type(notesArea, 'Draft bid margin note');

        rerender(<InboxScreen {...baseProps} tenders={[updatedTender]} onTenderUpdated={onTenderUpdated} />);
        expect(screen.getByText('Saved documents (1)')).toBeInTheDocument();
        expect(screen.getByPlaceholderText(/Bank guarantee/i)).toHaveValue('Draft bid margin note');
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('displays live per-tender document processing status on rows, detail banner, and empty summary', async () => {
      const user = userEvent.setup();
      const processingTender: Tender = {
        ...sampleTenders[0],
        id: 't-proc-1',
        title: 'Processing School Solar',
        description: '',
        cached_dossiers: [],
        doc_fetch_status: 'pending',
        doc_jobs_processing: 1,
        doc_jobs_pending: 2
      };
      const queuedTender: Tender = {
        ...sampleTenders[0],
        id: 't-queue-1',
        title: 'Queued Lab Equipment',
        description: '',
        cached_dossiers: [],
        doc_fetch_status: 'pending',
        doc_jobs_pending: 3
      };
      const listingOnlyTender: Tender = {
        ...sampleTenders[0],
        id: 't-list-1',
        title: 'Listing Only Tender',
        cached_dossiers: [],
        doc_fetch_status: 'none'
      };

      const { rerender } = render(
        <InboxScreen
          {...baseProps}
          tenders={[processingTender, queuedTender, listingOnlyTender]}
          docQueue={{
            isFetching: true,
            readyPending: 5,
            readyTenders: 2,
            awaitingScopePending: 0,
            totalPending: 5,
            processing: 1,
            processingTenders: 1,
            activeTenderIds: ['t-proc-1'],
            completedInRun: 0
          }}
        />
      );

      expect(screen.getByText('Processing…')).toBeInTheDocument();
      expect(screen.getByText('Queued (3)')).toBeInTheDocument();

      // Default selected (processingTender) shows active status banner and smart Summary text
      expect(screen.getByTestId('tender-doc-status')).toHaveTextContent('Actively processing 1 file(s)…');
      expect(screen.getByTestId('tender-doc-status')).toHaveTextContent('2 additional file(s) queued next.');
      expect(screen.getByText(/currently being processed/i)).toBeInTheDocument();

      // Clicking queued tender shows queued status banner & smart waiting summary
      await user.click(screen.getAllByText('Queued Lab Equipment')[0]);
      expect(screen.getByTestId('tender-doc-status')).toHaveTextContent('Queued for processing (3 file(s))');
      expect(screen.getByText(/queued for background extraction/i)).toBeInTheDocument();

      // Clicking listing-only tender distinguishes zero-attachment notice cleanly
      await user.click(screen.getAllByText('Listing Only Tender')[0]);
      expect(screen.getByTestId('tender-doc-status')).toHaveTextContent(
        'Portal listing only · No downloadable files provided'
      );

      // Transition processingTender to complete with saved document
      const completedTender: Tender = {
        ...processingTender,
        doc_fetch_status: 'complete',
        doc_jobs_processing: 0,
        doc_jobs_pending: 0,
        doc_jobs_done: 1,
        cached_dossiers: [
          {
            label: 'Tender Notice',
            localPath: '/api/dossiers/t-proc-1/doc.pdf',
            originalUrl: 'https://x/doc.pdf',
            mimeType: 'application/pdf',
            sha256: 'sha-proc-1'
          }
        ]
      };
      rerender(<InboxScreen {...baseProps} tenders={[completedTender, queuedTender, listingOnlyTender]} />);
      await user.click(screen.getAllByText('Processing School Solar')[0]);
      expect(screen.getByTestId('tender-doc-status')).toHaveTextContent('Processed · 1 document saved');
    });

    it('supports the Watching workflow with filter pill and Corrigendum alert banner (WS2)', async () => {
      const user = userEvent.setup();
      const onStatusChange = vi.fn();

      const urgentClosingDate = new Date(Date.now() + 2 * 86400000).toISOString();
      const tightDeadlineTender: Tender = {
        ...sampleTenders[0],
        id: 't-watch-1',
        title: 'Tight Deadline Solar Tender',
        closing_date: urgentClosingDate,
        closing_date_formatted: '2 days remaining',
        pipeline_status: 'New Opportunity'
      };

      const alreadyWatchingTender: Tender = {
        ...sampleTenders[1],
        id: 't-watch-2',
        title: 'Already Watched IT Infrastructure',
        closing_date: new Date(Date.now() + 1 * 86400000).toISOString(),
        closing_date_formatted: '1 day remaining',
        pipeline_status: 'Watching'
      };

      const amendedWatchedTender: Tender = {
        ...sampleTenders[0],
        id: 't-watch-3',
        title: 'Extended School Renovation Notice',
        closing_date: new Date(Date.now() + 10 * 86400000).toISOString(),
        closing_date_formatted: '10 days remaining',
        pipeline_status: 'Watching',
        has_corrigendum: 1,
        viewed: 0
      };

      render(
        <InboxScreen
          {...baseProps}
          tenders={[tightDeadlineTender, alreadyWatchingTender, amendedWatchedTender]}
          onStatusChange={onStatusChange}
        />
      );

      // 1. The duplicate in-Inbox amendment banner is gone (the bell and the Amended filter cover it).
      expect(screen.queryByText(/Corrigendum \/ Extension Notice:/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/View Amended/i)).not.toBeInTheDocument();

      // 2. Watching (2) quick filter pill is present in toolbar
      const watchingPill = screen.getByRole('button', { name: /Watching \(2\)/i });
      expect(watchingPill).toBeInTheDocument();

      // 3. For tight deadline tender (<= 5 days), button displays "Watch for Extension (!)"
      const watchBtn = screen.getByRole('button', { name: /Watch for Extension \(!\)/i });
      expect(watchBtn).toBeInTheDocument();

      // Click "Watch for Extension (!)" triggers onStatusChange with 'Watching'
      await user.click(watchBtn);
      expect(onStatusChange).toHaveBeenCalledWith(
        't-watch-1',
        'Watching',
        expect.objectContaining({ source: expect.any(String) })
      );

      // 4. Click Watching (2) pill to filter by Watching status
      await user.click(watchingPill);
      expect(screen.getAllByText('Already Watched IT Infrastructure').length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText('Extended School Renovation Notice').length).toBeGreaterThanOrEqual(1);

      // Detail shows "Watching" button when tender has Watching status
      expect(screen.getByRole('button', { name: /^Watching$/i })).toBeInTheDocument();
    });

    it('updates Result expected via onSetResultDate without overwriting unsaved notes and notifies onTenderDeleted on closed-tender cleanup', async () => {
      const user = userEvent.setup();
      const onSaveNotes = vi.fn().mockResolvedValue(undefined);
      const onSetResultDate = vi.fn().mockResolvedValue(undefined);
      const onTenderDeleted = vi.fn();

      const openTender: Tender = {
        ...sampleTenders[0],
        id: 't-res-safe-1',
        title: 'Open Result Date Tender',
        closing_date: new Date(Date.now() + 5 * 86400000).toISOString(),
        pipeline_status: 'New Opportunity'
      };
      const closed1: Tender = {
        ...sampleTenders[1],
        id: 't-closed-del-1',
        title: 'Expired Tender Delete Ok',
        closing_date: new Date(Date.now() - 5 * 86400000).toISOString(),
        pipeline_status: 'New Opportunity',
        is_bookmarked: 0,
        needs_review: 0
      };
      const closed2: Tender = {
        ...sampleTenders[1],
        id: 't-closed-del-2',
        title: 'Expired Tender Delete Fail',
        closing_date: new Date(Date.now() - 4 * 86400000).toISOString(),
        pipeline_status: 'New Opportunity',
        is_bookmarked: 0,
        needs_review: 0
      };

      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url.includes('t-closed-del-2')) {
          return { ok: false, status: 500, json: async () => ({ success: false, error: 'DB locked' }) };
        }
        return { ok: true, json: async () => ({ success: true }) };
      });
      vi.stubGlobal('fetch', fetchMock);

      try {
        render(
          <InboxScreen
            {...baseProps}
            tenders={[openTender, closed1, closed2]}
            onSaveNotes={onSaveNotes}
            onSetResultDate={onSetResultDate}
            onTenderDeleted={onTenderDeleted}
          />
        );

        const notesArea = screen.getByPlaceholderText(/Bank guarantee/i);
        await user.type(notesArea, 'Unsaved note');
        expect(onSaveNotes).not.toHaveBeenCalled();

        const dateInput = screen.getByLabelText(/Result expected/i);
        fireEvent.change(dateInput, { target: { value: '2026-12-20' } });
        expect(onSetResultDate).toHaveBeenCalledWith('t-res-safe-1', '2026-12-20');
        expect(onSaveNotes).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: /Delete now/i }));
        // Phase 1: bulk delete now asks for confirmation first.
        const confirmDialog = screen.getByRole('dialog', { name: 'Delete 2 closed tenders?' });
        await user.click(within(confirmDialog).getByRole('button', { name: 'Delete permanently' }));
        await waitFor(() => {
          expect(onTenderDeleted).toHaveBeenCalledTimes(1);
          expect(onTenderDeleted).toHaveBeenCalledWith('t-closed-del-1');
        });
        expect(onTenderDeleted).not.toHaveBeenCalledWith('t-closed-del-2');
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('excludes pipeline tenders from Inbox, restores previous Watching status on Undo, and populates closingDateISO on URL extract', async () => {
      const user = userEvent.setup();
      const onStatusChange = vi.fn().mockResolvedValue(undefined);
      const watchingTender: Tender = {
        ...sampleTenders[0],
        id: 't-inbox-watch-1',
        title: 'Watched Inbox Opportunity',
        pipeline_status: 'Watching'
      };
      const pipelineTender: Tender = {
        ...sampleTenders[0],
        id: 't-pipe-hidden-1',
        title: 'Already In Pipeline Bid',
        pipeline_status: 'Preparing Bid'
      };

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/tenders/extract-url' && init?.method === 'POST') {
          return {
            ok: true,
            json: async () => ({
              success: true,
              extracted: {
                title: 'ISO Deadline Notice',
                organization: 'Test Org',
                closingDateISO: '2026-12-28'
              }
            })
          } as any;
        }
        return { ok: true, json: async () => ({ success: true }) } as any;
      });
      vi.stubGlobal('fetch', fetchMock);

      try {
        render(
          <InboxScreen {...baseProps} tenders={[watchingTender, pipelineTender]} onStatusChange={onStatusChange} />
        );

        // Pipeline-stage tenders never leak into Inbox even when passed in props
        expect(screen.queryByText('Already In Pipeline Bid')).not.toBeInTheDocument();

        // Switch to Watching filter pill to view Watched Inbox Opportunity
        await user.click(screen.getByRole('button', { name: /Watching \(1\)/i }));
        expect(screen.getAllByText('Watched Inbox Opportunity').length).toBeGreaterThan(0);

        // Moving Watching -> Under Review and clicking Undo restores 'Watching', not hardcoded 'New Opportunity'
        await user.click(screen.getByRole('button', { name: /Track this bid/i }));
        expect(onStatusChange).toHaveBeenCalledWith(
          't-inbox-watch-1',
          'Under Review',
          expect.objectContaining({ source: expect.any(String) })
        );

        await user.click(await screen.findByRole('button', { name: 'Undo' }));
        expect(onStatusChange).toHaveBeenCalledWith(
          't-inbox-watch-1',
          'Watching',
          expect.objectContaining({ source: expect.any(String) })
        );

        // Paste URL populates closing_date from closingDateISO fallback
        await user.click(screen.getByRole('button', { name: /Add tender/i }));
        await user.click(screen.getByRole('tab', { name: /Paste URL/i }));
        await user.type(screen.getByLabelText('Opportunity URL'), 'https://example.gov.pk/notice/1');
        await user.click(screen.getByRole('button', { name: /Fetch & Extract/i }));

        await waitFor(() => {
          expect(screen.getByLabelText('Closing date')).toHaveValue('2026-12-28');
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
});
