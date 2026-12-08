import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SourcesScreen } from '../../src/client/components/SourcesScreen.js';
import type { PortalHealth, DomainTrack } from '../../src/shared/types.js';

describe('SourcesScreen component', () => {
  const samplePortals: PortalHealth[] = [
    {
      portal_id: 'punjab_eproc',
      portal_name: 'Punjab PPRA (eproc.punjab.gov.pk)',
      category: 'Regulatory',
      tier: 'http',
      base_url: 'https://ppra.punjab.gov.pk',
      tenders_url: 'http://eproc.punjab.gov.pk/ActiveTenders.aspx',
      status: 'online',
      last_scan_at: '2026-05-01T10:00:00+05:00',
      last_items_found: 15,
      consecutive_zero_yields: 0,
      last_error_message: null,
      access_mode: 'public',
      verified_status: 'Working'
    },
    {
      portal_id: 'tender_services',
      portal_name: 'Tender Services Pakistan',
      category: 'Aggregator',
      tier: 'http',
      base_url: 'https://tenderservice.pk',
      tenders_url: 'https://tenderservice.pk/tenders',
      login_url: 'https://tenderservice.pk/permits/login.php',
      status: 'hitl_required',
      last_scan_at: null,
      last_items_found: 0,
      consecutive_zero_yields: 0,
      last_error_message: null,
      access_mode: 'login_required',
      verified_status: 'Login required'
    }
  ];

  const sampleTracks: DomainTrack[] = [
    {
      id: 'track-solar',
      name: 'Solar & Clean Energy',
      positive_keywords: ['solar', 'photovoltaic'],
      negative_keywords: ['janitorial'],
      is_active: 1
    }
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders Portals view when initialTab="portals" and Settings sub-tabs when initialTab="settings"', () => {
    const { rerender } = render(
      <SourcesScreen
        initialTab="portals"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    expect(screen.getByRole('heading', { name: 'Portals' })).toBeInTheDocument();
    expect(screen.getByText('Punjab PPRA (eproc.punjab.gov.pk)')).toBeInTheDocument();
    expect(screen.getByText('Tender Services Pakistan')).toBeInTheDocument();

    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => [] } as any);
    rerender(
      <SourcesScreen
        initialTab="settings"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    expect(screen.getByRole('tab', { name: 'AI Tools' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Alerts & export' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Storage & logs' })).toBeInTheDocument();
  });

  it('renders Keywords view when initialTab="keywords" and shows tracks', () => {
    render(
      <SourcesScreen
        initialTab="keywords"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    expect(screen.getByText('Solar & Clean Energy')).toBeInTheDocument();
    expect(screen.getByText('solar')).toBeInTheDocument();
  });

  it('switches to the Danger zone section in Settings and renders accurate B12 wording', async () => {
    const user = userEvent.setup();

    vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => []
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          total_bytes: 5000000,
          passed_bytes: 2000000,
          passed_tenders: 3,
          tenders_with_documents: 8
        })
      } as any);

    render(
      <SourcesScreen
        initialTab="settings"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    await user.click(screen.getByRole('tab', { name: 'Danger zone' }));

    // Verify Bug B12 fix: mentions unreviewed opportunities and preserved pipeline/bookmarks
    await waitFor(() => {
      expect(screen.getByText(/Removes unreviewed opportunities from the inbox/i)).toBeInTheDocument();
      expect(
        screen.getByText(/Active bid pursuits, bookmarks, and pipeline records are preserved/i)
      ).toBeInTheDocument();
    });
  });

  it('opens and confirms Clear Inbox dialog (Bug B12)', async () => {
    const user = userEvent.setup();
    const handleClearInbox = vi.fn();

    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => []
    } as any);

    render(
      <SourcesScreen
        initialTab="settings"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={handleClearInbox}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    await user.click(screen.getByRole('tab', { name: 'Danger zone' }));

    const clearInboxBtn = await screen.findByRole('button', { name: 'Clear Inbox' });
    await user.click(clearInboxBtn);

    const dialog = screen.getByRole('dialog', { name: 'Clear the Inbox?' });
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText(/Unreviewed opportunities in the inbox will be cleared/i)).toBeInTheDocument();

    // Confirm dialog button
    const confirmBtn = within(dialog).getByRole('button', { name: 'Clear Inbox' });
    await user.click(confirmBtn);

    expect(handleClearInbox).toHaveBeenCalledTimes(1);
  });

  it('handles adding, editing, and deleting domain tracks', async () => {
    const user = userEvent.setup();
    const handleSaveTrack = vi.fn();
    const handleDeleteTrack = vi.fn();

    render(
      <SourcesScreen
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={handleSaveTrack}
        onDeleteTrack={handleDeleteTrack}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    // 1. Add domain dialog
    const addDomainBtn = screen.getByRole('button', { name: /Add domain/i });
    await user.click(addDomainBtn);

    const addDialog = screen.getByRole('dialog', { name: 'Add domain' });
    expect(addDialog).toBeInTheDocument();

    const nameInput = within(addDialog).getByLabelText(/Domain name/i);
    await user.type(nameInput, 'Information Technology');

    const posInput = within(addDialog).getByLabelText(/Words to look for/i);
    await user.type(posInput, 'software, cloud');

    const saveBtn = within(addDialog).getByRole('button', { name: 'Save' });
    await user.click(saveBtn);

    expect(handleSaveTrack).toHaveBeenCalledWith(
      expect.objectContaining({
        id: undefined,
        name: 'Information Technology',
        positive_keywords: ['software', 'cloud'],
        negative_keywords: []
      })
    );

    // 2. Edit domain dialog
    const editBtn = screen.getByRole('button', { name: 'Edit Solar & Clean Energy' });
    await user.click(editBtn);

    const editDialog = screen.getByRole('dialog', { name: 'Edit domain' });
    const editSaveBtn = within(editDialog).getByRole('button', { name: 'Save' });
    await user.click(editSaveBtn);
    expect(handleSaveTrack).toHaveBeenCalled();

    // 3. Delete domain dialog
    const deleteBtn = screen.getByRole('button', { name: 'Delete Solar & Clean Energy' });
    await user.click(deleteBtn);

    const delDialog = screen.getByRole('dialog', { name: 'Delete this domain?' });
    const delConfirmBtn = within(delDialog).getByRole('button', { name: 'Delete' });
    await user.click(delConfirmBtn);
    expect(handleDeleteTrack).toHaveBeenCalledWith('track-solar');
  });

  it('handles HITL verification flow, retry, and portal editing in Portals tab', async () => {
    const user = userEvent.setup();
    const handleLaunchHitl = vi.fn();
    const handleVerifyHitl = vi.fn();
    const handleScanSinglePortal = vi.fn();
    const handleUpdatePortal = vi.fn();

    const portalsWithOffline: PortalHealth[] = [
      ...samplePortals,
      {
        portal_id: 'kppra',
        portal_name: 'KPK KPPRA',
        category: 'Regulatory',
        tier: 'http',
        base_url: 'https://kppra.gov.pk',
        tenders_url: 'https://kppra.gov.pk',
        status: 'error',
        last_scan_at: null,
        last_items_found: 0,
        consecutive_zero_yields: 3,
        last_error_message: 'Offline',
        access_mode: 'offline_broken'
      }
    ];

    render(
      <SourcesScreen
        initialTab="portals"
        portals={portalsWithOffline}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={handleUpdatePortal}
        onLaunchHitl={handleLaunchHitl}
        onVerifyHitl={handleVerifyHitl}
        onScanSinglePortal={handleScanSinglePortal}
      />
    );

    // Verify now button for Tender Services (needs verification)
    const verifyNowBtn = screen.getByRole('button', { name: 'Verify now' });
    await user.click(verifyNowBtn);
    expect(handleLaunchHitl).toHaveBeenCalledWith('tender_services');

    // Click "I've finished" button
    const finishedBtn = screen.getByRole('button', { name: "I've finished" });
    await user.click(finishedBtn);
    expect(handleVerifyHitl).toHaveBeenCalledWith('tender_services');

    // Click Retry button on offline portal
    const retryBtn = screen.getByRole('button', { name: 'Retry' });
    await user.click(retryBtn);
    expect(handleScanSinglePortal).toHaveBeenCalledWith('kppra');

    // Edit portal details
    const editPortalBtn = screen.getByRole('button', { name: 'Edit Punjab PPRA (eproc.punjab.gov.pk)' });
    await user.click(editPortalBtn);

    const editDialog = screen.getByRole('dialog', { name: /Edit Punjab PPRA/ });

    // Edit name, tenders page address, and website address inputs
    const nameInput = within(editDialog).getByLabelText(/Portal name|Name/);
    await user.clear(nameInput);
    await user.type(nameInput, 'Punjab PPRA eProcurement');

    const webAddrInput = within(editDialog).getByLabelText('Website address');
    await user.clear(webAddrInput);
    await user.type(webAddrInput, 'https://eproc.punjab.gov.pk/home');

    vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ username: '', loginUrl: '', hasPassword: false })
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true })
      } as any);

    const loginDetailsBtn = within(editDialog).getByRole('button', { name: /Login details/i });
    await user.click(loginDetailsBtn);

    // In credentials modal, submit or trigger success
    const credHeading = await screen.findByRole('heading', { name: 'Portal credentials' });
    expect(credHeading).toBeInTheDocument();
    const userField = await screen.findByLabelText(/Username or email|Email or username/i);
    await user.type(userField, 'operator@domain.com');
    const passField = screen.getByLabelText(/Password/i);
    await user.type(passField, 'SecretPass123!');

    const verifyBtn = screen.getByRole('button', { name: /Save & Log In/i });
    await user.click(verifyBtn);

    await waitFor(
      () => {
        expect(handleUpdatePortal).toHaveBeenCalledWith('punjab_eproc', { status: 'online' });
      },
      { timeout: 3000 }
    );

    // Reopen edit dialog to test save
    await user.click(editPortalBtn);
    const editDialog2 = screen.getByRole('dialog', { name: /Edit Punjab PPRA/ });
    const webAddrInput2 = within(editDialog2).getByLabelText('Website address');
    await user.clear(webAddrInput2);
    await user.type(webAddrInput2, 'https://eproc.punjab.gov.pk/home');
    const savePortalBtn = within(editDialog2).getByRole('button', { name: 'Save' });
    await user.click(savePortalBtn);
    expect(handleUpdatePortal).toHaveBeenCalledWith(
      'punjab_eproc',
      expect.objectContaining({
        base_url: 'https://eproc.punjab.gov.pk/home'
      })
    );

    // Test Auto-find tender page button inside edit portal dialog
    await user.click(editPortalBtn);
    const editDialog3 = screen.getByRole('dialog', { name: /Edit Punjab PPRA/ });
    vi.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        tendersUrl: 'https://bpptwo.vdc.services:5451/Tenders',
        message: 'Discovered tender page (10 listings found)'
      })
    } as any);
    const autoFindBtn = within(editDialog3).getByRole('button', { name: /Auto-find tender page/i });
    await user.click(autoFindBtn);
    await waitFor(() => {
      expect(within(editDialog3).getByText(/Discovered tender page/i)).toBeInTheDocument();
    });
    const cancelPortalBtn = within(editDialog3).getByRole('button', { name: 'Cancel' });
    await user.click(cancelPortalBtn);
    expect(screen.queryByRole('dialog', { name: /Edit Punjab PPRA/ })).not.toBeInTheDocument();
  });

  it('handles error when loading data settings fails', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('Data API failure'));

    render(
      <SourcesScreen
        initialTab="settings"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith('Failed to load data settings:', expect.any(Error));
    });
  });

  it('handles backups, document pruning, and factory reset in Settings Storage & Logs sub-tab', async () => {
    const user = userEvent.setup();
    const handleEraseAll = vi.fn();

    vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ name: 'backup_1.db', created_at: '2026-05-01T10:00:00Z', size_bytes: 500000 }]
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          total_bytes: 10000000,
          passed_bytes: 4000000,
          passed_tenders: 2,
          tenders_with_documents: 5
        })
      } as any)
      // Prune endpoint response
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ freed_bytes: 4000000, tenders: 2 })
      } as any)
      // Reload backups & storage after prune
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ total_bytes: 0, passed_bytes: 0, passed_tenders: 0, tenders_with_documents: 0 })
      } as any);

    render(
      <SourcesScreen
        initialTab="settings"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={handleEraseAll}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    await user.click(screen.getByRole('tab', { name: 'Storage & logs' }));

    // Prune documents
    const pruneBtn = await screen.findByRole('button', { name: /Delete files for passed tenders/ });
    await user.click(pruneBtn);

    const pruneDialog = screen.getByRole('dialog', { name: 'Delete files for passed tenders?' });
    const pruneConfirmBtn = within(pruneDialog).getByRole('button', { name: 'Delete files' });
    await user.click(pruneConfirmBtn);

    await waitFor(() => {
      expect(screen.getByText(/Deleted files for 2 passed tenders and freed/)).toBeInTheDocument();
    });

    // Dismiss message
    const dismissBtn = screen.getByRole('button', { name: 'Dismiss' });
    await user.click(dismissBtn);

    // Export CSV with scope change under Alerts & Export sub-tab
    await user.click(screen.getByRole('tab', { name: 'Alerts & export' }));
    const scopeSelect = screen.getByLabelText(/What to include/i);
    await user.selectOptions(scopeSelect, 'inbox');
    const exportBtn = screen.getByRole('button', { name: /Export/i });
    await user.click(exportBtn);

    // Erase all data confirmation dialog under the Danger zone section (3.7)
    await user.click(screen.getByRole('tab', { name: 'Danger zone' }));
    const eraseBtn = screen.getByRole('button', { name: 'Erase all data' });
    await user.click(eraseBtn);

    const eraseDialog = screen.getByRole('dialog', { name: 'Erase all data?' });
    const eraseConfirmBtn = within(eraseDialog).getByRole('button', { name: 'Erase everything' });
    expect(eraseConfirmBtn).toBeDisabled();

    const typeInput = within(eraseDialog).getByLabelText('Type CLEAR to confirm');
    await user.type(typeInput, 'CLEAR');
    expect(eraseConfirmBtn).toBeEnabled();

    await user.click(eraseConfirmBtn);
    expect(handleEraseAll).toHaveBeenCalledTimes(1);
  });

  it('handles manual backup and prune error messages in Data tab', async () => {
    const user = userEvent.setup();

    vi.spyOn(global, 'fetch')
      // initial load
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ total_bytes: 1000, passed_bytes: 500, passed_tenders: 2, tenders_with_documents: 2 })
      } as any)
      // backup success
      .mockResolvedValueOnce({ ok: true } as any)
      // reload after backup
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ total_bytes: 1000, passed_bytes: 500, passed_tenders: 2, tenders_with_documents: 2 })
      } as any)
      // prune failure
      .mockResolvedValueOnce({ ok: false } as any)
      // reload after prune
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ total_bytes: 1000, passed_bytes: 500, passed_tenders: 2, tenders_with_documents: 2 })
      } as any);

    render(
      <SourcesScreen
        initialTab="settings"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    await user.click(screen.getByRole('tab', { name: 'Storage & logs' }));

    // 1. Back up now
    const backupBtn = await screen.findByRole('button', { name: /Back up now/i });
    await user.click(backupBtn);

    await waitFor(() => {
      expect(screen.getByText('Backup created.')).toBeInTheDocument();
    });

    // 2. Prune failure
    const pruneBtn = screen.getByRole('button', { name: /Delete files for passed tenders/ });
    await user.click(pruneBtn);

    const pruneDialog = screen.getByRole('dialog', { name: 'Delete files for passed tenders?' });
    const pruneConfirmBtn = within(pruneDialog).getByRole('button', { name: 'Delete files' });
    await user.click(pruneConfirmBtn);

    await waitFor(() => {
      expect(screen.getByText('Could not delete the files.')).toBeInTheDocument();
    });
  });

  it('allows adding a new procurement portal through the dialog', async () => {
    const user = userEvent.setup();
    const handleAddPortal = vi.fn().mockResolvedValue(true);

    render(
      <SourcesScreen
        initialTab="portals"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onAddPortal={handleAddPortal}
        onDeletePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    // Click "+ Add portal"
    const addBtn = screen.getByRole('button', { name: /Add portal/i });
    await user.click(addBtn);

    // Dialog appears
    const dialog = screen.getByRole('dialog', { name: 'Add procurement portal' });
    expect(dialog).toBeInTheDocument();

    const nameInput = screen.getByPlaceholderText('e.g. Sindh Irrigation Department');
    const urlInput = screen.getByPlaceholderText('https://example.gov.pk/tenders');

    await user.type(nameInput, 'Custom Irrigation Department');
    await user.type(urlInput, 'https://irrigation.punjab.gov.pk/tenders');

    const submitBtn = within(dialog).getByRole('button', { name: 'Add portal' });
    await user.click(submitBtn);

    await waitFor(() => {
      expect(handleAddPortal).toHaveBeenCalledTimes(1);
      expect(handleAddPortal).toHaveBeenCalledWith(
        expect.objectContaining({
          portal_name: 'Custom Irrigation Department',
          tenders_url: 'https://irrigation.punjab.gov.pk/tenders',
          category: 'Provincial'
        })
      );
    });
  });

  it('allows deleting a portal through the confirmation dialog', async () => {
    const user = userEvent.setup();
    const handleDeletePortal = vi.fn().mockResolvedValue(true);

    render(
      <SourcesScreen
        initialTab="portals"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onAddPortal={vi.fn()}
        onDeletePortal={handleDeletePortal}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    // Click delete on first portal
    const deleteBtn = screen.getByRole('button', { name: /Delete Punjab PPRA/i });
    await user.click(deleteBtn);

    // Confirm dialog appears
    const dialog = screen.getByRole('dialog', { name: 'Delete this portal?' });
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText(/Are you sure you want to remove/i)).toBeInTheDocument();

    const confirmBtn = within(dialog).getByRole('button', { name: 'Delete' });
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(handleDeletePortal).toHaveBeenCalledTimes(1);
      expect(handleDeletePortal).toHaveBeenCalledWith('punjab_eproc');
    });
  });

  it('Plan D: displays structured last_error_code chip on errored portals', () => {
    const portalsWithErrorCode = [
      {
        ...samplePortals[0],
        status: 'error' as const,
        last_error_code: 'TIMEOUT' as const,
        last_error_message: 'Timed out after 15s'
      }
    ];

    render(
      <SourcesScreen
        initialTab="portals"
        portals={portalsWithErrorCode}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    // 3.4: plain-language text; the raw code and message move to a tooltip.
    const error = screen.getByTestId('portal-error');
    expect(error).toHaveTextContent('The website took too long to respond');
    expect(error).toHaveAttribute('title', 'TIMEOUT · Timed out after 15s');
  });

  describe('Portals page search, tabs and groups (3.4)', () => {
    const portals = [
      {
        ...samplePortals[0],
        portal_id: 'p-a',
        portal_name: 'Alpha Board',
        category: 'Regulatory',
        status: 'online' as const
      },
      {
        ...samplePortals[0],
        portal_id: 'p-b',
        portal_name: 'Beta Authority',
        category: 'Federal',
        status: 'error' as const,
        last_error_code: 'NETWORK_UNREACHABLE' as const,
        last_error_message: 'getaddrinfo ENOTFOUND'
      },
      {
        ...samplePortals[0],
        portal_id: 'p-c',
        portal_name: 'Gamma Fund',
        category: 'Federal',
        status: 'online' as const
      }
    ];
    const renderPortals = () =>
      render(
        <SourcesScreen
          initialTab="portals"
          portals={portals}
          tracks={sampleTracks}
          onSaveTrack={vi.fn()}
          onDeleteTrack={vi.fn()}
          onClearInbox={vi.fn()}
          onEraseAll={vi.fn()}
          onUpdatePortal={vi.fn()}
          onLaunchHitl={vi.fn()}
          onVerifyHitl={vi.fn()}
          onScanSinglePortal={vi.fn()}
        />
      );

    it('groups by category, shows tab counts and one summary line', () => {
      renderPortals();
      expect(screen.getByRole('heading', { name: /Federal/ })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /Regulatory/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /^All\s*3$/ })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: /^Needs attention\s*1$/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /^Working\s*2$/ })).toBeInTheDocument();
      expect(screen.getByTestId('portals-summary')).toHaveTextContent('2 of 3 portals are working.');
      expect(screen.queryByText(/sources checked successfully/)).toBeNull();
      expect(screen.getByText("Couldn't reach the website")).toBeInTheDocument();
    });

    it('filters by tab and by search text', async () => {
      const user = userEvent.setup();
      renderPortals();
      await user.click(screen.getByRole('tab', { name: /^Needs attention\s*1$/ }));
      expect(screen.getByText('Beta Authority')).toBeInTheDocument();
      expect(screen.queryByText('Alpha Board')).toBeNull();

      await user.click(screen.getByRole('tab', { name: /^All\s*3$/ }));
      await user.type(screen.getByRole('searchbox', { name: 'Search portals' }), 'gamma');
      expect(screen.getByText('Gamma Fund')).toBeInTheDocument();
      expect(screen.queryByText('Beta Authority')).toBeNull();

      await user.clear(screen.getByRole('searchbox', { name: 'Search portals' }));
      await user.type(screen.getByRole('searchbox', { name: 'Search portals' }), 'zzz');
      expect(screen.getByText('No portals match your search')).toBeInTheDocument();
    });
  });

  it('Plan B: renders and saves Daily Digest & Closing Alerts settings in Alerts & Export sub-tab', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          total_bytes: 1024,
          passed_bytes: 0,
          passed_tenders: 0,
          tenders_with_documents: 1,
          digest: {
            settings: {
              enabled: true,
              webhookUrl: 'https://hooks.example/test',
              withinHours: 48,
              lastSentDatePkt: null
            },
            summary: { closingSoonCount: 4, unacknowledgedCorrigendaCount: 2, newMatchesLast24hCount: 5 }
          }
        })
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          settings: {
            enabled: true,
            webhookUrl: 'https://hooks.example/updated',
            withinHours: 72,
            lastSentDatePkt: null
          }
        })
      } as any)
      .mockResolvedValue({ ok: true, json: async () => [] } as any);

    render(
      <SourcesScreen
        initialTab="settings"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    await user.click(screen.getByRole('tab', { name: 'Alerts & export' }));

    expect(await screen.findByText(/4 closing within 48h/i)).toBeInTheDocument();
    expect(screen.getByText(/2 unread corrigenda/i)).toBeInTheDocument();

    const webhookInput = screen.getByPlaceholderText('https://hooks.slack.com/services/...');
    await user.clear(webhookInput);
    await user.type(webhookInput, 'https://hooks.example/updated');

    await user.click(screen.getByRole('button', { name: 'Save digest settings' }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/system/digest/settings',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('https://hooks.example/updated')
        })
      );
    });
  });

  it('configures SMTP email digest settings and sends a test digest in Alerts & Export sub-tab', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/backups') {
          return { ok: true, json: async () => [] } as any;
        }
        if (url === '/api/storage') {
          return {
            ok: true,
            json: async () => ({
              total_bytes: 2048,
              passed_bytes: 0,
              passed_tenders: 0,
              tenders_with_documents: 2,
              digest: {
                settings: {
                  enabled: false,
                  webhookUrl: '',
                  withinHours: 48,
                  lastSentDatePkt: null,
                  smtp: {
                    enabled: false,
                    host: '',
                    port: 587,
                    secure: false,
                    user: '',
                    hasPassword: false,
                    from: '',
                    to: ''
                  }
                },
                summary: { closingSoonCount: 2, unacknowledgedCorrigendaCount: 1, newMatchesLast24hCount: 3 }
              }
            })
          } as any;
        }
        if (url === '/api/system/digest/settings' && init?.method === 'POST') {
          return {
            ok: true,
            json: async () => ({ success: true, settings: { enabled: false, webhookUrl: '', withinHours: 48 } })
          } as any;
        }
        if (url === '/api/system/digest/test' && init?.method === 'POST') {
          return {
            ok: true,
            json: async () => ({ success: true, sentChannels: ['email'] })
          } as any;
        }
        return { ok: true, json: async () => [] } as any;
      });

    render(
      <SourcesScreen
        initialTab="settings"
        initialSettingsTab="alerts"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    const hostInput = await screen.findByPlaceholderText('smtp.gmail.com');
    await user.click(screen.getByLabelText('Enable daily email digest (SMTP, 08:00 PKT)'));
    await user.type(hostInput, 'smtp.gmail.com');
    await user.type(screen.getByPlaceholderText('alerts@example.com'), 'alerts@firm.com');
    await user.type(screen.getByPlaceholderText('App password or SMTP secret'), 'secret-pass');
    await user.type(screen.getByPlaceholderText('tenders@yourfirm.com'), 'alerts@firm.com');
    await user.type(screen.getByPlaceholderText('bidmanager@yourfirm.com, director@yourfirm.com'), 'lead@firm.com');

    await user.click(screen.getByRole('button', { name: 'Save digest settings' }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/system/digest/settings',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"smtp.gmail.com"')
        })
      );
    });

    await user.click(screen.getByRole('button', { name: 'Send test digest' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith('/api/system/digest/test', expect.objectContaining({ method: 'POST' }));
      expect(screen.getByText(/Test digest sent via email/i)).toBeInTheDocument();
    });
  });

  it('auto-prepends https:// on bare domains in Add Portal and keeps dialog open on error', async () => {
    const user = userEvent.setup();
    const handleAddPortal = vi
      .fn()
      .mockRejectedValueOnce(new Error('Target URL resolves to a restricted address'))
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    render(
      <SourcesScreen
        initialTab="portals"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onAddPortal={handleAddPortal}
        onDeletePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: /Add portal/i }));

    const dialog = screen.getByRole('dialog', { name: 'Add procurement portal' });
    await user.type(screen.getByPlaceholderText('e.g. Sindh Irrigation Department'), 'Custom Irrigation');
    await user.type(screen.getByPlaceholderText('https://example.gov.pk/tenders'), 'irrigation.punjab.gov.pk/tenders');

    const submitBtn = within(dialog).getByRole('button', { name: 'Add portal' });
    await user.click(submitBtn);

    await waitFor(() => {
      expect(handleAddPortal).toHaveBeenCalledWith(
        expect.objectContaining({
          portal_name: 'Custom Irrigation',
          tenders_url: 'https://irrigation.punjab.gov.pk/tenders',
          base_url: 'https://irrigation.punjab.gov.pk/tenders'
        })
      );
      expect(within(dialog).getByText('Target URL resolves to a restricted address')).toBeInTheDocument();
    });
    expect(screen.getByRole('dialog', { name: 'Add procurement portal' })).toBeInTheDocument();

    // Returning false also keeps dialog open and displays fallback error message
    await user.click(submitBtn);
    await waitFor(() => {
      expect(within(dialog).getByText('Failed to add portal')).toBeInTheDocument();
    });

    // Succeeding on retry closes dialog
    await user.click(submitBtn);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Add procurement portal' })).not.toBeInTheDocument();
    });
  });

  it('hides Reset to default URL for user-added portals and keeps Edit dialog open when save fails', async () => {
    const user = userEvent.setup();
    const handleUpdatePortal = vi
      .fn()
      .mockRejectedValueOnce(new Error('Invalid tenders_url'))
      .mockResolvedValueOnce(true);

    const customPortals: PortalHealth[] = [
      ...samplePortals,
      {
        portal_id: 'custom_irrigation',
        portal_name: 'Custom Irrigation Portal',
        category: 'Provincial',
        tier: 'http',
        base_url: 'https://irrigation.punjab.gov.pk',
        tenders_url: 'https://irrigation.punjab.gov.pk/tenders',
        status: 'online',
        last_scan_at: null,
        last_items_found: 0,
        consecutive_zero_yields: 0,
        last_error_message: null,
        access_mode: 'public',
        verified_status: 'User-added portal',
        is_builtin: false
      }
    ];

    render(
      <SourcesScreen
        initialTab="portals"
        portals={customPortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={handleUpdatePortal}
        onAddPortal={vi.fn()}
        onDeletePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Edit Custom Irrigation Portal' }));

    const editDialog = screen.getByRole('dialog', { name: /Edit Custom Irrigation Portal/ });
    expect(within(editDialog).queryByRole('button', { name: /Reset to default URL/i })).not.toBeInTheDocument();

    const webAddrInput = within(editDialog).getByLabelText('Website address');
    await user.clear(webAddrInput);
    await user.type(webAddrInput, 'irrigation.punjab.gov.pk/new-tenders');

    const saveBtn = within(editDialog).getByRole('button', { name: 'Save' });
    await user.click(saveBtn);

    await waitFor(() => {
      expect(handleUpdatePortal).toHaveBeenCalledWith('custom_irrigation', {
        portal_name: 'Custom Irrigation Portal',
        tenders_url: 'https://irrigation.punjab.gov.pk/new-tenders',
        base_url: 'https://irrigation.punjab.gov.pk/new-tenders'
      });
      expect(within(editDialog).getByText('Invalid tenders_url')).toBeInTheDocument();
    });
    expect(screen.getByRole('dialog', { name: /Edit Custom Irrigation Portal/ })).toBeInTheDocument();

    await user.click(saveBtn);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Edit Custom Irrigation Portal/ })).not.toBeInTheDocument();
    });
  });

  it('passes removeUnreviewedTenders option when checkbox is checked in Delete portal dialog', async () => {
    const user = userEvent.setup();
    const handleDeletePortal = vi.fn().mockResolvedValue(true);

    render(
      <SourcesScreen
        initialTab="portals"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onAddPortal={vi.fn()}
        onDeletePortal={handleDeletePortal}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: /Delete Punjab PPRA/i }));

    const dialog = screen.getByRole('dialog', { name: 'Delete this portal?' });
    const checkbox = within(dialog).getByRole('checkbox', {
      name: /Also remove unreviewed inbox tenders from this portal/i
    });
    expect(checkbox).not.toBeChecked();
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(handleDeletePortal).toHaveBeenCalledTimes(1);
      expect(handleDeletePortal).toHaveBeenCalledWith('punjab_eproc', { removeUnreviewedTenders: true });
    });
  });

  it('renders Settings retention status & triggers cleanup/reconciliation using live flat server payloads', async () => {
    const user = userEvent.setup();
    const storagePayload = {
      total_bytes: 4096,
      passed_bytes: 1024,
      passed_tenders: 1,
      tenders_with_documents: 3,
      retention: {
        enabled: true,
        graceDays: 2,
        passedRetentionDays: 10,
        pendingSlimCount: 3,
        expiredUnreviewedCount: 1,
        agedOutPassedCount: 4,
        awaitingScopeCount: 2
      }
    };

    vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as any)
      .mockResolvedValueOnce({ ok: true, json: async () => storagePayload } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ slimmedCount: 2, expiredDeletedCount: 1, passedRetiredCount: 3 })
      } as any)
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as any)
      .mockResolvedValueOnce({ ok: true, json: async () => storagePayload } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ orphanFoldersCount: 1, missingFilesRemovedFromTenders: 2, trashCleanedBytes: 2048 })
      } as any)
      .mockResolvedValueOnce({ ok: true, json: async () => [] } as any)
      .mockResolvedValueOnce({ ok: true, json: async () => storagePayload } as any);

    render(
      <SourcesScreen
        initialTab="settings"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    expect(await screen.findByText('Automatic retention and clean-up')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Storage & logs' }));

    expect(screen.getByText('Passed, waiting to slim').nextElementSibling).toHaveTextContent('3');
    expect(screen.getByText('Expired, never reviewed').nextElementSibling).toHaveTextContent('1');
    expect(screen.getByText('Aged-out Passed').nextElementSibling).toHaveTextContent('4');
    expect(screen.getByText('Waiting for scope').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByRole('checkbox', { name: /Enable background automatic cleanup/i })).toBeChecked();

    await user.click(screen.getByRole('button', { name: /Run retention cleanup now/i }));
    await waitFor(() => {
      expect(
        screen.getByText(
          /Retention cycle complete: slimmed 2 passed tenders, deleted 1 expired unreviewed tenders, and purged 3 aged-out records\./i
        )
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Reconcile files on disk/i }));
    await waitFor(() => {
      expect(
        screen.getByText(
          /File reconciliation complete: removed 1 orphan folders, pruned 2 missing DB records, cleaned 2(\.0)? KB of old trash\./i
        )
      ).toBeInTheDocument();
    });
  });

  it('lists failed document jobs in Storage & Logs and triggers Retry and Dismiss actions (3.5)', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/backups') {
          return { ok: true, json: async () => [] } as any;
        }
        if (url === '/api/storage') {
          return {
            ok: true,
            json: async () => ({
              total_bytes: 1024,
              passed_bytes: 0,
              passed_tenders: 0,
              tenders_with_documents: 1,
              failed_doc_jobs: [
                {
                  id: 'job-ui-1',
                  tender_id: 't-1',
                  tender_title: 'Solar Substation Tender',
                  portal_id: 'epms_ppra',
                  portal_name: 'Federal PPRA (EPMS)',
                  doc_url: 'https://epms.ppra.gov.pk/files/rfp.pdf',
                  doc_label: 'RFP PDF',
                  attempts: 3,
                  max_attempts: 3,
                  last_error: 'HTTP 503 Timeout',
                  updated_at: '2026-12-01'
                }
              ]
            })
          } as any;
        }
        if (url === '/api/system/ingest-jobs/job-ui-1/retry' && init?.method === 'POST') {
          return { ok: true, json: async () => ({ success: true, tenderId: 't-1' }) } as any;
        }
        if (url === '/api/system/ingest-jobs/job-ui-1' && init?.method === 'DELETE') {
          return { ok: true, json: async () => ({ success: true, tenderId: 't-1' }) } as any;
        }
        return { ok: true, json: async () => [] } as any;
      });

    render(
      <SourcesScreen
        initialTab="settings"
        initialSettingsTab="storage"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    expect(await screen.findByText('Solar Substation Tender')).toBeInTheDocument();
    expect(screen.getByText(/HTTP 503 Timeout/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/system/ingest-jobs/job-ui-1/retry',
        expect.objectContaining({ method: 'POST' })
      );
      expect(screen.getByText(/Queued failed document download for retry/i)).toBeInTheDocument();
    });

    const dismissButtons = screen.getAllByRole('button', { name: 'Dismiss' });
    await user.click(dismissButtons[dismissButtons.length - 1]);
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/system/ingest-jobs/job-ui-1',
        expect.objectContaining({ method: 'DELETE' })
      );
      expect(screen.getByText(/Dismissed failed document job/i)).toBeInTheDocument();
    });
  });

  it('connects Anthropic Claude from its own card without leaving a false "Unsaved changes" note in AI Tools', async () => {
    const user = userEvent.setup();
    const notConnected = (provider: string, baseUrl = '', model = '') => ({
      provider,
      configured: false,
      maskedKey: null,
      keySource: null,
      model,
      baseUrl,
      status: 'not_connected'
    });
    const storage = {
      total_bytes: 1024,
      passed_bytes: 0,
      passed_tenders: 0,
      tenders_with_documents: 1,
      ai_connections: {
        deepseek: {
          ...notConnected('deepseek', 'https://api.deepseek.com/v1', 'deepseek-flash'),
          configured: true,
          maskedKey: 'sk-••••9999',
          keySource: 'own',
          status: 'connected'
        },
        claude: notConnected('claude', 'https://api.anthropic.com/v1', 'claude-sonnet-5-5'),
        gemini: notConnected('gemini'),
        openai_compat: notConnected('openai_compat')
      },
      ai_tool_models: { proposal_studio: { provider: 'deepseek' } }
    };
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/backups') {
          return { ok: true, json: async () => [] } as any;
        }
        if (url === '/api/storage') {
          return { ok: true, json: async () => storage } as any;
        }
        if (url === '/api/ai/connection' && init?.method === 'POST') {
          storage.ai_connections.claude = {
            ...storage.ai_connections.claude,
            configured: true,
            maskedKey: 'sk-a••••1234',
            keySource: 'own',
            status: 'connected'
          } as any;
          return {
            ok: true,
            json: async () => ({
              success: true,
              connection: storage.ai_connections.claude,
              message: 'Anthropic Claude connected.'
            })
          } as any;
        }
        return { ok: true, json: async () => [] } as any;
      });

    render(
      <SourcesScreen
        initialTab="settings"
        initialSettingsTab="ai"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    const claudeCard = await screen.findByTestId('ai-connection-claude');
    await waitFor(() => expect(screen.getByTestId('settings-save-state')).toHaveTextContent('All changes saved.'));

    await user.type(within(claudeCard).getByLabelText(/API key/), 'sk-ant-test-key-1234');
    expect(screen.getByTestId('settings-save-state')).toHaveTextContent('Unsaved changes in');
    await user.click(within(claudeCard).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/ai/connection',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ provider: 'claude', model: 'claude-sonnet-5-5', apiKey: 'sk-ant-test-key-1234' })
        })
      );
      expect(screen.getByText('Anthropic Claude connected.')).toBeInTheDocument();
      expect(screen.getByTestId('settings-save-state')).toHaveTextContent('All changes saved.');
    });
  });

  it('persists Desktop tray notification toggle and match-score threshold, rejecting out-of-range values (4.3)', async () => {
    const user = userEvent.setup();
    let saved = { enabled: true, minMatchScore: 80 };
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/storage') {
          return {
            ok: true,
            json: async () => ({
              total_bytes: 0,
              passed_bytes: 0,
              passed_tenders: 0,
              tenders_with_documents: 0,
              toast_alerts: saved
            })
          } as any;
        }
        if (url === '/api/system/toast-alerts' && init?.method === 'POST') {
          saved = JSON.parse(String(init.body));
          return { ok: true, json: async () => ({ success: true, settings: saved }) } as any;
        }
        return { ok: true, json: async () => [] } as any;
      });

    render(
      <SourcesScreen
        initialTab="settings"
        initialSettingsTab="alerts"
        portals={samplePortals}
        tracks={sampleTracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onClearInbox={vi.fn()}
        onEraseAll={vi.fn()}
        onUpdatePortal={vi.fn()}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
        onScanSinglePortal={vi.fn()}
      />
    );

    const toggle = await screen.findByRole('checkbox', { name: 'Show desktop notifications' });
    await waitFor(() => expect(toggle).toBeChecked());
    const scoreInput = screen.getByLabelText('Minimum match score (50–100)');
    expect(scoreInput).toHaveValue(80);

    await user.clear(scoreInput);
    await user.type(scoreInput, '120');
    await user.click(screen.getByRole('button', { name: 'Save notifications' }));
    expect(await screen.findByText(/between 50 and 100/)).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(c => String(c[0]) === '/api/system/toast-alerts')).toBe(false);

    await user.click(toggle);
    await user.clear(scoreInput);
    await user.type(scoreInput, '90');
    await user.click(screen.getByRole('button', { name: 'Save notifications' }));

    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/system/toast-alerts',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ enabled: false, minMatchScore: 90 }) })
      )
    );
    expect(await screen.findByText('Desktop notification settings saved.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Minimum match score (50–100)')).toHaveValue(90));
    expect(screen.getByRole('checkbox', { name: 'Show desktop notifications' })).not.toBeChecked();
  });
});
