// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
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
    expect(screen.getByLabelText('Upload company logo')).toBeInTheDocument();
    expect(screen.getByLabelText('Upload letterhead')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Update company' }));

    // Verify Knowledge Card
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/vault/cards/card-1/verify',
      expect.objectContaining({ method: 'PATCH' })
    );

    // Delete company requires confirmation dialog before issuing DELETE
    await user.click(screen.getByRole('button', { name: 'Delete Apex Eng' }));
    expect(screen.getByRole('dialog', { name: /Delete company\?/i })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/vault/companies/comp-1',
      expect.objectContaining({ method: 'DELETE' })
    );

    await user.click(screen.getByRole('button', { name: /^Delete$/ }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/vault/companies/comp-1',
        expect.objectContaining({ method: 'DELETE' })
      );
    });
  });

  it('renders Potential Duplicate Cards side by side and merges a pair into the primary (4.4)', async () => {
    const user = userEvent.setup();
    const card = (id: string, title: string, verified: number, fields: Record<string, unknown>) => ({
      id,
      company_id: 'comp-1',
      card_type: 'project_credential',
      title,
      verified,
      valid_until: null,
      fields,
      created_at: '2026-11-23',
      updated_at: '2026-11-23'
    });
    let merged = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vault/companies') {
        return {
          ok: true,
          json: async () => [{ id: 'comp-1', legal_name: 'Apex Engineering Pvt Ltd', short_name: 'Apex Eng' }]
        } as any;
      }
      if (url === '/api/vault/cards/duplicates') {
        return {
          ok: true,
          json: async () => ({
            pairs: merged
              ? []
              : [
                  {
                    primary: card('card-p', 'Solar Microgrid PESCO', 1, { client: 'PESCO' }),
                    duplicate: card('card-d', 'Solar Microgrid (PESCO)', 0, { value: 'PKR 50M', year: 2024 }),
                    reason: 'similar_title',
                    similarity: 0.91
                  }
                ]
          })
        } as any;
      }
      if (url === '/api/vault/cards/merge' && init?.method === 'POST') {
        merged = true;
        return {
          ok: true,
          json: async () => ({ success: true, card: card('card-p', 'Solar Microgrid PESCO', 1, {}) })
        } as any;
      }
      if (url === '/api/vault/warnings') return { ok: true, json: async () => ({ expiringStatutoryCards: [] }) } as any;
      return { ok: true, json: async () => [] } as any;
    });
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as any);

    render(<VaultTab />);

    const banner = await screen.findByRole('region', { name: 'Potential duplicate cards' });
    expect(within(banner).getByTestId('dup-primary')).toHaveTextContent('Solar Microgrid PESCO');
    expect(within(banner).getByTestId('dup-primary')).toHaveTextContent('Verified');
    expect(within(banner).getByTestId('dup-duplicate')).toHaveTextContent('Solar Microgrid (PESCO)');
    expect(within(banner).getByTestId('dup-duplicate')).toHaveTextContent('2 fields');

    await user.click(within(banner).getByRole('button', { name: /Merge "Solar Microgrid \(PESCO\)" into/ }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/vault/cards/merge',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ primaryId: 'card-p', duplicateId: 'card-d' })
        })
      )
    );
    expect(
      await screen.findByText(/Merged "Solar Microgrid \(PESCO\)" into "Solar Microgrid PESCO"/)
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Potential duplicate cards' })).toBeNull());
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
    expect(screen.getByRole('tab', { name: 'Gaps & team' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Proposal Studio' })).toBeInTheDocument();

    // Switch to Gaps & Team, verify Open Firm Vault shortcut, and run Analyze Gaps
    await user.click(screen.getByRole('tab', { name: 'Gaps & team' }));
    await user.click(screen.getByRole('button', { name: /Open Firm Vault/i }));
    expect(handleOpenVault).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Analyze gaps' }));
    await waitFor(() => {
      expect(screen.getByText(/Statutory Registration: PEC C4/i)).toBeInTheDocument();
    });

    // Switch to Proposal Studio and run Detect RFP Forms
    await user.click(screen.getByRole('tab', { name: 'Proposal Studio' }));
    await user.click(screen.getByRole('button', { name: 'Detect RFP forms' }));
    await waitFor(() => {
      expect(screen.getByText('TECH-1')).toBeInTheDocument();
    });
  });

  it('supports multi-file Vault uploads, Extract Cards trigger, and Promote to Vault on Won bids', async () => {
    const user = userEvent.setup();
    const vaultFetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vault/companies') {
        return {
          ok: true,
          json: async () => [
            {
              id: 'comp-1',
              legal_name: 'Apex Engineering Pvt Ltd',
              short_name: 'Apex Eng',
              created_at: '2026-11-23',
              updated_at: '2026-11-23'
            }
          ]
        } as any;
      }
      if (url === '/api/vault/documents') {
        return {
          ok: true,
          json: async () => [
            {
              id: 'doc-1',
              company_id: 'comp-1',
              doc_kind: 'statutory_certificate',
              title: 'PEC Renewal 2026',
              file_path: 'data/firm-vault/comp-1/docs/pec.pdf',
              mime_type: 'application/pdf',
              size_bytes: 2048,
              chunk_count: 3,
              created_at: '2026-11-25'
            }
          ]
        } as any;
      }
      if (url === '/api/vault/documents/doc-1/extract-cards' && init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            method: 'deterministic',
            skippedDuplicates: 0,
            cards: [
              {
                id: 'c1',
                company_id: 'comp-1',
                card_type: 'statutory_proof',
                title: 'PEC C2 License',
                verified: 0,
                fields: {}
              },
              {
                id: 'c2',
                company_id: 'comp-1',
                card_type: 'statutory_proof',
                title: 'NTN Certificate',
                verified: 0,
                fields: {}
              }
            ]
          })
        } as any;
      }
      if (url === '/api/vault/cards' || url === '/api/tenders/t-won-ui/bid-team') {
        return { ok: true, json: async () => (url.includes('bid-team') ? { members: [] } : []) } as any;
      }
      if (url === '/api/vault/warnings') {
        return { ok: true, json: async () => ({ expiringStatutoryCards: [] }) } as any;
      }
      if (url === '/api/proposals/t-won-ui') {
        return {
          ok: true,
          json: async () => ({
            tender_id: 't-won-ui',
            forms: [],
            snapshots: [],
            drafts: [
              {
                id: 'draft-won-1',
                tender_id: 't-won-ui',
                pack_type: 'pack3_technical',
                title: 'Technical Proposal Pack 3',
                version: 1,
                status: 'draft',
                docx_path: 'data/proposals/t-won-ui/tech.docx',
                working_docx_path: 'data/proposals/t-won-ui/tech-WORKING.docx',
                outline: [],
                citations: [],
                created_at: '2026-11-25',
                updated_at: '2026-11-25'
              }
            ]
          })
        } as any;
      }
      if (url === '/api/proposals/drafts/draft-won-1/promote-to-vault' && init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            source: 'working_docx',
            card: {
              id: 'card-promoted-1',
              title: 'Technical Proposal Pack 3',
              card_type: 'project_credential',
              verified: 0
            }
          })
        } as any;
      }
      if (url === '/api/proposals/t-won-ui/redraft-section' && init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            sectionHeading: 'Approach & Methodology',
            markdown: '## Approach & Methodology\n\nFact-locked grid O&M plan.',
            citations: ['Card: NTDC 132kV Substation'],
            mode: 'deterministic',
            snippetFilename: 'snippet-approach-123.docx'
          })
        } as any;
      }
      if (url === '/api/proposals/t-won-ui/prepare-bid' && init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            tender: {
              id: 't-won-ui',
              canonical_id: 't-won-ui',
              title: 'Grid Modernization EPC',
              organization: 'NTDC',
              portal_id: 'epms_ppra',
              portal_name: 'Federal PPRA (EPMS)',
              direct_url: 'https://epms.ppra.gov.pk/public/tenders/tender-details/2',
              secondary_sources: [],
              domain_tracks: ['Power'],
              matched_keywords: ['grid'],
              match_score: 90,
              cached_dossiers: [],
              has_corrigendum: 0,
              pipeline_status: 'Won',
              status_notes: '',
              is_bookmarked: 0,
              viewed: 1,
              created_at: '2026-11-10',
              updated_at: '2026-11-25'
            },
            forms: [
              {
                id: 'frm-1',
                tender_id: 't-won-ui',
                form_code: 'TECH-1',
                title: 'Technical Proposal Submission Form',
                source_doc: 'RFP.pdf',
                page_range: 'p. 3',
                target_pack: 'pack3_technical',
                fidelity: 'rebuilt',
                status: 'include'
              }
            ],
            drafts: [],
            steps: {
              leadAssigned: true,
              gapAnalysisRan: true,
              formsDetected: true,
              pack1Generated: true,
              technicalPackGenerated: false
            }
          })
        } as any;
      }
      return { ok: true, json: async () => ({}) } as any;
    });

    vi.spyOn(global, 'fetch').mockImplementation(vaultFetchMock as any);

    const { unmount } = render(<VaultTab />);
    await waitFor(() => {
      expect(screen.getByText('PEC Renewal 2026')).toBeInTheDocument();
    });

    // Document input allows multi-file upload (3.6: it now lives in the Upload documents dialog)
    await user.click(screen.getByRole('button', { name: 'Upload documents' }));
    const uploadText = screen.getByText('Upload PDF / DOCX');
    const fileInput = uploadText.parentElement?.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(fileInput?.multiple).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Done' }));
    // Click Extract Cards
    await user.click(screen.getByRole('button', { name: 'Extract cards' }));
    await waitFor(() => {
      expect(vaultFetchMock).toHaveBeenCalledWith(
        '/api/vault/documents/doc-1/extract-cards',
        expect.objectContaining({ method: 'POST' })
      );
      expect(screen.getByText(/Extracted 2 unverified card\(s\) from "PEC Renewal 2026"/i)).toBeInTheDocument();
    });

    unmount();

    const wonTender: Tender = {
      id: 't-won-ui',
      canonical_id: 't-won-ui',
      reference_no: 'RFP-2026-WON',
      title: 'Grid Modernization EPC',
      organization: 'NTDC',
      portal_id: 'epms_ppra',
      portal_name: 'Federal PPRA (EPMS)',
      direct_url: 'https://epms.ppra.gov.pk/public/tenders/tender-details/2',
      secondary_sources: [],
      domain_tracks: ['Power'],
      matched_keywords: ['grid'],
      match_score: 90,
      publish_date: '2026-11-10',
      closing_date: '2026-11-30T14:00:00+05:00',
      closing_date_formatted: '30 Nov 2026',
      estimated_value: 'PKR 100M',
      location: 'Lahore',
      description: 'Substation turnkey upgrade.',
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'Won',
      status_notes: '',
      is_bookmarked: 0,
      viewed: 1,
      created_at: '2026-11-10',
      updated_at: '2026-11-25'
    };

    render(
      <Detail
        tender={wonTender}
        corrigenda={[]}
        onAcknowledgeCorrigendum={async () => {}}
        onSaveNotes={async () => {}}
        onToggleBookmark={() => {}}
      />
    );

    const studioTab = await screen.findByRole('tab', { name: 'Proposal Studio' });
    await user.click(studioTab);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Promote to Vault' })).toBeInTheDocument();
    });

    await user.selectOptions(screen.getByLabelText('Promote card type'), 'project_credential');
    await user.click(screen.getByRole('button', { name: 'Promote to Vault' }));

    await waitFor(() => {
      expect(vaultFetchMock).toHaveBeenCalledWith(
        '/api/proposals/drafts/draft-won-1/promote-to-vault',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ cardType: 'project_credential' })
        })
      );
      expect(
        screen.getByText(/Promoted "Technical Proposal Pack 3" to Firm Vault \(unverified\)/i)
      ).toBeInTheDocument();
    });

    // Section-level redraft & paste-in snippet (3.2)
    await user.type(screen.getByLabelText('Redraft instructions'), 'Highlight grid SLA guarantees');
    await user.click(screen.getByRole('button', { name: 'Redraft section' }));

    await waitFor(() => {
      expect(vaultFetchMock).toHaveBeenCalledWith(
        '/api/proposals/t-won-ui/redraft-section',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            sectionHeading: 'Approach & Methodology',
            instructions: 'Highlight grid SLA guarantees'
          })
        })
      );
      expect(screen.getByText(/Fact-locked grid O&M plan\./i)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Snippet \.docx/i })).toHaveAttribute(
        'href',
        '/api/proposals/t-won-ui/snippets/snippet-approach-123.docx'
      );
    });

    // One-click Prepare bid workspace button (Phase 3)
    await user.click(screen.getByRole('button', { name: 'Prepare bid' }));
    await waitFor(() => {
      expect(vaultFetchMock).toHaveBeenCalledWith(
        '/api/proposals/t-won-ui/prepare-bid',
        expect.objectContaining({ method: 'POST' })
      );
      expect(screen.getByText(/Bid workspace prepared: Lead assigned, Gap analysis ready/i)).toBeInTheDocument();
    });
  });
});
