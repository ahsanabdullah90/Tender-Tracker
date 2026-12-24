import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PortalHealth, Tender } from '../../src/shared/types.js';
import {
  asList,
  fileToBase64,
  formatBytes,
  formatMegabytes,
  formatRelativeAge,
  humanizeCode,
  pipelineStatusLabel,
  isPortalOffline,
  isSemanticKeyword,
  keywordText
} from '../../src/client/utils/format.js';
import { TenderRow } from '../../src/client/components/inbox/TenderRow.js';
import { ApiError, apiJson, apiMutate } from '../../src/client/utils/apiClient.js';
import { TenderConfirmDialog } from '../../src/client/components/pipeline/TenderConfirmDialog.js';

import { isEpadsPortalUrl, notifyEpadsOpen, resolvePortalLaunchUrl } from '../../src/client/utils/portalLinks.js';

const baseTender: Tender = {
  id: 'tender-util-1',
  canonical_id: 'canon-util-1',
  reference_no: 'REF-100',
  title: 'Supply of Inverters',
  organization: 'Energy Dept',
  portal_id: 'epads',
  portal_name: 'EPADS',
  direct_url: 'https://eprocure.gov.pk/t/1',
  secondary_sources: [],
  domain_tracks: ['Solar'],
  matched_keywords: ['inverter'],
  match_score: 90,
  publish_date: null,
  closing_date: '2026-12-20T12:00:00Z',
  closing_date_formatted: '20 Dec 2026',
  estimated_value: null,
  location: null,
  description: 'Procurement scope',
  cached_dossiers: [
    {
      label: 'RFP.pdf',
      localPath: 'EPADS_REF-100_RFP.pdf',
      originalUrl: 'https://eprocure.gov.pk/t/1/rfp.pdf',
      mimeType: 'application/pdf',
      sha256: 'abc123',
      sizeBytes: 2 * 1024 * 1024,
      addedAt: '2026-11-20T00:00:00Z'
    }
  ],
  has_corrigendum: 0,
  pipeline_status: 'Under Review',
  status_notes: 'Reviewing spec',
  is_bookmarked: 0,
  viewed: 1,
  created_at: '2026-11-20T00:00:00Z',
  updated_at: '2026-11-20T00:00:00Z'
};

function makePortal(overrides: Partial<PortalHealth>): PortalHealth {
  return {
    portal_id: 'test',
    portal_name: 'Test Portal',
    category: 'Federal/Regional',
    tier: 'http',
    base_url: 'https://example.gov.pk',
    tenders_url: 'https://example.gov.pk/tenders',
    status: 'online',
    last_scan_at: null,
    last_items_found: 0,
    consecutive_zero_yields: 0,
    last_error_message: null,
    access_mode: 'public',
    ...overrides
  };
}

describe('Client Utilities & Shared Modal Accessibility', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('pipelineStatusLabel uses the board stage names', () => {
    expect(pipelineStatusLabel('Under Review')).toBe('To Be Decided');
    expect(pipelineStatusLabel('Planned')).toBe('Planned');
    expect(pipelineStatusLabel('Preparing Bid')).toBe('In Progress');
    expect(pipelineStatusLabel('Submitted')).toBe('Submitted');
    expect(pipelineStatusLabel('Won')).toBe('Won');
  });

  it('humanizeCode turns stored codes into sentence-case text (4.1)', () => {
    expect(humanizeCode('statutory_proof')).toBe('Statutory proof');
    expect(humanizeCode('deadline_extension')).toBe('Deadline extension');
    expect(humanizeCode('')).toBe('');
  });

  it('reads matched-keyword markers as data and strips them for display (4.2)', () => {
    expect(isSemanticKeyword('✨ grid storage')).toBe(true);
    expect(isSemanticKeyword('solar')).toBe(false);
    expect(keywordText('✨ grid storage')).toBe('grid storage');
    expect(keywordText('🔍 #inverter')).toBe('inverter');
    expect(keywordText('solar')).toBe('solar');
  });

  it('TenderRow shows a semantic match as an icon badge, not an emoji (4.2)', () => {
    const { container } = render(
      <TenderRow
        tender={{ ...baseTender, matched_keywords: ['✨ inverter'] }}
        selected={false}
        unread={false}
        onSelect={() => {}}
      />
    );
    const badge = screen.getByText('Semantic');
    expect(badge.querySelector('svg')).not.toBeNull();
    expect(container.textContent).not.toContain('✨');
  });

  it('TenderRow puts the title first with the deadline beside it, then the organisation (4.4)', () => {
    const closing = new Date(Date.now() + 10 * 3600000).toISOString();
    render(
      <TenderRow
        tender={{ ...baseTender, closing_date: closing, match_score: 72 }}
        selected={false}
        unread={false}
        onSelect={() => {}}
      />
    );
    const row = screen.getByRole('button');
    const title = screen.getByText('Supply of Inverters');
    const deadline = screen.getByText(/Closes in \d+h/);
    expect(title.parentElement).toBe(deadline.parentElement);
    const meta = screen.getByTestId('row-meta');
    expect(meta.textContent!.startsWith('Energy Dept')).toBe(true);
    expect(meta.textContent).not.toContain('EPADS');
    expect(within(meta).getByTitle('Energy Dept · EPADS · Solar')).toBeInTheDocument();
    expect(within(meta).getByText(/72%/)).toHaveTextContent('Match 72%');
    expect(row.textContent!.indexOf('Supply of Inverters')).toBeLessThan(row.textContent!.indexOf('Energy Dept'));
  });

  describe('format utilities', () => {
    it('asList parses JSON array strings safely and passes arrays through', () => {
      expect(asList<string>('["a","b"]')).toEqual(['a', 'b']);
      expect(asList<string>('{invalid')).toEqual([]);
      expect(asList<number>([1, 2])).toEqual([1, 2]);
      expect(asList<string>(null)).toEqual([]);
    });

    it('formatBytes and formatMegabytes format byte sizes across units', () => {
      expect(formatBytes(512)).toBe('512 B');
      expect(formatBytes(2048)).toBe('2 KB');
      expect(formatBytes(1.5 * 1024 ** 2)).toBe('1.5 MB');
      expect(formatBytes(2.5 * 1024 ** 3)).toBe('2.50 GB');
      expect(formatMegabytes(5 * 1024 * 1024)).toBe('5.00');
    });

    it('formatRelativeAge formats timestamps, compactHours, prefixes, and empty states', () => {
      expect(formatRelativeAge(null)).toBe('Never');
      expect(formatRelativeAge(null, { empty: 'Never checked' })).toBe('Never checked');

      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-22T12:00:00Z'));

      expect(formatRelativeAge('2026-11-22T12:00:00Z')).toBe('just now');
      expect(formatRelativeAge('2026-11-22T11:45:00Z')).toBe('15 min ago');
      expect(formatRelativeAge('2026-11-22T09:00:00Z', { prefix: 'Checked' })).toBe('Checked 3 h ago');
      expect(formatRelativeAge('2026-11-20T12:00:00Z')).toBe('2 days ago');
      expect(formatRelativeAge('2026-11-22T08:00:00Z', { compactHours: true })).toBe('4h ago');
    });

    it('fileToBase64 strips the DataURL prefix from FileReader output', async () => {
      const file = new File(['hello'], 'test.txt', { type: 'text/plain' });
      const encoded = await fileToBase64(file);
      expect(encoded).toBe(btoa('hello'));
    });

    it('isPortalOffline identifies selector_broken, error, and offline_broken portals', () => {
      expect(isPortalOffline(makePortal({ status: 'selector_broken' }))).toBe(true);
      expect(isPortalOffline(makePortal({ status: 'error' }))).toBe(true);
      expect(isPortalOffline(makePortal({ access_mode: 'offline_broken' }))).toBe(true);
      expect(isPortalOffline(makePortal({ status: 'online' }))).toBe(false);
      expect(isPortalOffline(makePortal({ status: 'hitl_required' }))).toBe(false);
    });
  });

  describe('apiClient helpers', () => {
    it('apiJson calls bare fetch(url) for default GET requests without extra init headers', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ count: 3 })
      } as unknown as Response);

      const res = await apiJson<{ count: number }>('/api/kpis');
      expect(res).toEqual({ count: 3 });
      expect(fetchSpy).toHaveBeenCalledWith('/api/kpis');
    });

    it('apiJson throws ApiError on !res.ok (even with partial mocks) and on success === false', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce({ ok: false } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ success: false, message: 'Scan already active' })
        } as unknown as Response);

      await expect(apiJson('/api/failing')).rejects.toMatchObject({
        name: 'ApiError',
        status: 500,
        message: 'HTTP 500'
      });

      await expect(apiJson('/api/scan/start')).rejects.toBeInstanceOf(ApiError);
    });

    it('apiMutate omits body/headers when body is undefined and sends JSON when body is supplied', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ ok: true })
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ saved: true })
        } as unknown as Response);

      await apiMutate('/api/tenders/1/fetch-documents', 'POST');
      expect(fetchSpy).toHaveBeenNthCalledWith(1, '/api/tenders/1/fetch-documents', { method: 'POST' });

      await apiMutate('/api/tracks', 'POST', { name: 'Solar' });
      expect(fetchSpy).toHaveBeenNthCalledWith(2, '/api/tracks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Solar' })
      });
    });
  });

  describe('Shared Modal Accessibility', () => {
    it('Delete confirm dialog renders an accessible dialog with safe Cancel focus and Escape dismissal', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      const onConfirmDelete = vi.fn().mockResolvedValue(undefined);

      render(
        <TenderConfirmDialog
          kind="delete"
          tender={baseTender}
          isOpen={true}
          onClose={onClose}
          onConfirm={onConfirmDelete}
        />
      );

      const dialog = screen.getByRole('dialog', { name: 'Delete this tender permanently?' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
      expect(screen.getByText(/2\.00 MB/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);

      // A tracked tender needs a reason to leave the Pipeline (EX-1b).
      expect(screen.getByRole('button', { name: 'Delete permanently' })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Not our field' }));
      await user.click(screen.getByRole('button', { name: 'Delete permanently' }));
      expect(onConfirmDelete).toHaveBeenCalledWith('tender-util-1', 'Not our field');
    });

    it('Pass confirm dialog renders an accessible dialog with safe Keep Tracking focus and Escape dismissal', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      const onConfirmPass = vi.fn().mockResolvedValue(undefined);

      render(
        <TenderConfirmDialog
          kind="pass"
          tender={baseTender}
          isOpen={true}
          onClose={onClose}
          onConfirm={onConfirmPass}
        />
      );

      const dialog = screen.getByRole('dialog', { name: 'Pass this active bid?' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Keep tracking' })).toHaveFocus();

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: 'No partner' }));
      await user.click(screen.getByRole('button', { name: 'Pass & Remove Files' }));
      expect(onConfirmPass).toHaveBeenCalledWith('tender-util-1', 'No partner');
    });

    it('rewrites EPADS portal links to #/tenders/Epadtenders and copies reference_no', () => {
      expect(isEpadsPortalUrl('https://portalkp.eprocure.gov.pk/#/?tender=EPADS-K-26120804158&pdid=639261')).toBe(true);
      expect(resolvePortalLaunchUrl('https://portalkp.eprocure.gov.pk/#/?tender=EPADS-K-26120804158&pdid=639261')).toBe(
        'https://portalkp.eprocure.gov.pk/#/tenders/Epadtenders'
      );
      expect(resolvePortalLaunchUrl('https://portalsindh.eprocure.gov.pk/#/?tender=EPADS-S-1&pdid=2')).toBe(
        'https://portalsindh.eprocure.gov.pk/#/tenders/Epadtenders'
      );
      expect(resolvePortalLaunchUrl('https://epms.ppra.gov.pk/public/tenders/tender-details/TS1')).toBe(
        'https://epms.ppra.gov.pk/public/tenders/tender-details/TS1'
      );

      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      const info = vi.fn();
      notifyEpadsOpen(
        'https://portalkp.eprocure.gov.pk/#/?tender=EPADS-K-26120804158&pdid=639261',
        'EPADS-K-26120804158',
        { info }
      );
      expect(writeText).toHaveBeenCalledWith('EPADS-K-26120804158');
      expect(info).toHaveBeenCalledWith('Copied EPADS-K-26120804158', expect.stringContaining('Tender No'));
    });
  });
});
