// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VaultTab } from '../../src/client/components/sources/VaultTab';
import { Detail } from '../../src/client/components/inbox/Detail';
import type { Tender } from '../../src/shared/types';

describe('Phase 4 & 5 UI: VaultTab & Detail Proposal/Gap Sub-tabs', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders VaultTab with expiry warnings, allows adding/editing a company, and verifying Knowledge Cards', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vault/companies' && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 'comp-1',
              legal_name: 'Apex Engineering Pvt Ltd',
              short_name: 'Apex Eng',
              ntn: '1234567-8',
              logo_path: 'data/firm-vault/comp-1/assets/logo.png',
              created_at: '2026-11-23',
              updated_at: '2026-11-23'
            }
          ]
        } as any;
      }
      if (url === '/api/vault/documents') {
        return { ok: true, json: async () => [] } as any;
      }
      if (url === '/api/vault/cards' && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 'card-1',
              company_id: 'comp-1',
              card_type: 'statutory_proof',
              title: 'PEC C4 Certificate',
              verified: 0,
              valid_until: '2026-12-10',
              fields: { summary: 'Renew before Dec 10' },
              created_at: '2026-11-23',
              updated_at: '2026-11-23'
            }
          ]
        } as any;
      }
      if (url === '/api/vault/warnings') {
        return {
          ok: true,
          json: async () => ({
            expiringStatutoryCards: [
              { id: 'card-1', title: 'PEC C4 Certificate', valid_until: '2026-12-10', is_expired: false }
            ]
          })
        } as any;
      }
      if (url === '/api/vault/cards/card-1/verify' && init?.method === 'PATCH') {
        return { ok: true, json: async () => ({ success: true }) } as any;
      }
      if (url === '/api/vault/companies' && init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            company: { id: 'comp-1', legal_name: 'Apex Engineering Pvt Ltd', short_name: 'Apex Eng' }
          })
        } as any;
      }
      return { ok: true, json: async () => ({}) } as any;
    });
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as any);

    render(<VaultTab />);

    await waitFor(() => {
      expect(screen.getByText('Apex Eng')).toBeInTheDocument();
    });

    // 30-day expiry warning banner & Logo chip rendered
    expect(screen.getByText(/1 statutory certificate\(s\) expired or expiring within 30 days/i)).toBeInTheDocument();
    expect(screen.getByText('Logo')).toBeInTheDocument();

    // Edit company opens pre-filled form with Logo/Letterhead inputs
    await user.click(screen.getByRole('button', { name: 'Edit Apex Eng' }));
    expect(screen.getByLabelText('Upload Company Logo')).toBeInTheDocument();
    expect(screen.getByLabelText('Upload Letterhead')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Update Company' }));

    // Verify Knowledge Card
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/vault/cards/card-1/verify',
      expect.objectContaining({ method: 'PATCH' })
    );

    // Delete company requires confirmation dialog before issuing DELETE
    await user.click(screen.getByRole('button', { name: 'Delete Apex Eng' }));
    expect(screen.getByRole('dialog', { name: /Delete company\?/i })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/vault/companies/comp-1', expect.objectContaining({ method: 'DELETE' }));

    await user.click(screen.getByRole('button', { name: /^Delete$/ }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/vault/companies/comp-1',
        expect.objectContaining({ method: 'DELETE' })
      );
    });
  });

  it('switches Detail sub-tabs between Overview, Gaps & Team, and Proposal Studio for Preparing Bid tenders', async () => {
    const user = userEvent.setup();
    const handleOpenVault = vi.fn();
    const preparingTender: Tender = {
      id: 't-studio-ui',
      canonical_id: 't-studio-ui',
      reference_no: 'RFP-2026-UI',
      title: 'Solar Microgrid Turnkey RFP',
      organization: 'Ministry of Energy',
      portal_id: 'epms_ppra',
      portal_name: 'Federal PPRA (EPMS)',
      direct_url: 'https://epms.ppra.gov.pk/public/tenders/tender-details/1',
      secondary_sources: [],
      domain_tracks: ['Solar Energy'],
      matched_keywords: ['solar'],
      match_score: 92,
      publish_date: '2026-11-20',
      closing_date: '2026-12-20T14:00:00+05:00',
      closing_date_formatted: '20 Dec 2026',
      estimated_value: 'PKR 50M',
      location: 'Islamabad',
      description: 'Supply and install solar microgrid.',
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'Preparing Bid',
      status_notes: '',
      is_bookmarked: 0,
      viewed: 1,
      created_at: '2026-11-20',
      updated_at: '2026-11-20'
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vault/companies') {
        return {
          ok: true,
          json: async () => [{ id: 'comp-1', legal_name: 'Apex Eng Pvt Ltd', short_name: 'Apex Eng' }]
        } as any;
      }
      if (url === '/api/tenders/t-studio-ui/bid-team') {
        return { ok: true, json: async () => ({ members: [] }) } as any;
      }
      if (url === '/api/tenders/t-studio-ui/gaps' && init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            gap_report: {
              generated_at: '2026-11-23',
              model: 'deepseek-chat',
              summary: 'Missing PEC C4 card.',
              overall_readiness: 'critical_gaps',
              gaps: [
                {
                  area: 'Statutory Registration',
                  requirement: 'PEC C4',
                  description: 'No verified PEC C4 card found.',
                  risk_level: 'high',
                  recommendation: 'Upload PEC C4 certificate in Firm Vault.'
                }
              ]
            },
            tender: {
              ...preparingTender,
              gap_report: {
                generated_at: '2026-11-23',
                model: 'deepseek-chat',
                summary: 'Missing PEC C4 card.',
                overall_readiness: 'critical_gaps',
                gaps: [
                  {
                    area: 'Statutory Registration',
                    requirement: 'PEC C4',
                    description: 'No verified PEC C4 card found.',
                    risk_level: 'high',
                    recommendation: 'Upload PEC C4 certificate in Firm Vault.'
                  }
                ]
              }
            }
          })
        } as any;
      }
      if (url === '/api/proposals/t-studio-ui') {
        return {
          ok: true,
          json: async () => ({ forms: [], drafts: [], snapshots: [] })
        } as any;
      }
      if (url === '/api/proposals/t-studio-ui/forms/detect' && init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            forms: [
              {
                id: 'frm-1',
                tender_id: 't-studio-ui',
                form_code: 'TECH-1',
                title: 'TECH-1: Submission Form',
                source_doc: 'RFP.pdf',
                page_range: 'p. 1',
                target_pack: 'pack3_technical',
                fidelity: 'rebuilt',
                status: 'include'
              }
            ]
          })
        } as any;
      }
      return { ok: true, json: async () => ({}) } as any;
    });
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as any);

    render(
      <Detail
        tender={preparingTender}
        corrigenda={[]}
        onAcknowledgeCorrigendum={async () => {}}
        onSaveNotes={async () => {}}
        onToggleBookmark={() => {}}
        onOpenVault={handleOpenVault}
      />
    );

    // Sub-tabs are rendered
    expect(screen.getByRole('tab', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Gaps & Team' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Proposal Studio' })).toBeInTheDocument();

    // Switch to Gaps & Team, verify Open Firm Vault shortcut, and run Analyze Gaps
    await user.click(screen.getByRole('tab', { name: 'Gaps & Team' }));
    await user.click(screen.getByRole('button', { name: /Open Firm Vault/i }));
    expect(handleOpenVault).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Analyze Gaps' }));
    await waitFor(() => {
      expect(screen.getByText(/Statutory Registration: PEC C4/i)).toBeInTheDocument();
    });

    // Switch to Proposal Studio and run Detect RFP Forms
    await user.click(screen.getByRole('tab', { name: 'Proposal Studio' }));
    await user.click(screen.getByRole('button', { name: 'Detect RFP Forms' }));
    await waitFor(() => {
      expect(screen.getByText('TECH-1')).toBeInTheDocument();
    });
  });
});
