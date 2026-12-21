// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StudioBidTeamBar } from '../../src/client/components/studio/StudioBidTeamBar';
import { StudioPreflightStrip } from '../../src/client/components/studio/StudioPreflightStrip';
import { ProposalStudioSection } from '../../src/client/components/inbox/ProposalStudioSection';
import type { CompanyProfile, StudioPreflightSummary, Tender } from '../../src/shared/types';

const nowIso = new Date().toISOString();
const companies: CompanyProfile[] = [
  {
    id: 'c-primary',
    legal_name: 'Alpha Engineering Pvt Ltd',
    short_name: 'Alpha Eng',
    firm_role: 'own_primary',
    created_at: nowIso,
    updated_at: nowIso
  },
  {
    id: 'c-sister',
    legal_name: 'Beta Tech Pvt Ltd',
    short_name: 'Beta Tech',
    firm_role: 'own_sister',
    created_at: nowIso,
    updated_at: nowIso
  },
  {
    id: 'c-jv',
    legal_name: 'Gamma Solar JV',
    short_name: 'Gamma Solar',
    firm_role: 'jv_partner',
    created_at: nowIso,
    updated_at: nowIso
  }
];

const warnPreflight: StudioPreflightSummary = {
  ready: false,
  hasPrimaryCompany: false,
  leadCompany: null,
  jvPartners: [],
  verifiedCardsCount: 0,
  indexedDocsCount: 0,
  expiredRegistrations: [],
  checks: [
    {
      key: 'lead_bidder',
      status: 'warn',
      label: 'Lead bidder',
      detail: 'Choose your primary company in Firm Vault (no Lead Bidder assigned).'
    },
    { key: 'jv_partners', status: 'info', label: 'JV partners', detail: 'Solo bid (no JV partners selected).' },
    { key: 'vault_cards', status: 'warn', label: 'Vault cards', detail: 'No verified Vault cards found.' },
    { key: 'rfp_docs', status: 'warn', label: 'RFP docs', detail: 'No indexed client/RFP documents yet.' },
    {
      key: 'registrations',
      status: 'info',
      label: 'Registrations',
      detail: 'Select a Lead Bidder to check registration expiry dates.'
    }
  ]
};

const sampleTender: Tender = {
  id: 't-s4-ui',
  canonical_id: 't-s4-ui',
  reference_no: 'RFP-S4',
  title: 'Education LMS Rollout',
  organization: 'HED KP',
  portal_id: 'kppra',
  portal_name: 'KPPRA',
  direct_url: 'https://example.com/s4-ui',
  secondary_sources: [],
  domain_tracks: [],
  matched_keywords: [],
  match_score: 85,
  publish_date: nowIso,
  closing_date: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  closing_date_formatted: 'Soon',
  estimated_value: null,
  location: null,
  description: '',
  cached_dossiers: [],
  has_corrigendum: 0,
  pipeline_status: 'Preparing Bid',
  status_notes: '',
  is_bookmarked: 0,
  viewed: 1,
  created_at: nowIso,
  updated_at: nowIso
};

describe('StudioBidTeamBar & StudioPreflightStrip (S-4)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('lists only own companies in Lead selector, prompts when no primary company exists, and persists JV toggles', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        bidTeam: [{ company_id: 'c-primary', role: 'lead' }],
        preflight: { ...warnPreflight, hasPrimaryCompany: true }
      })
    }));
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch);

    render(
      <StudioBidTeamBar
        tenderId="t-s4-ui"
        companies={companies}
        bidTeam={[]}
        hasPrimaryCompany={false}
        onSaved={onSaved}
      />
    );

    const leadSelect = screen.getByLabelText('Lead bidder');
    expect(within(leadSelect).getByRole('option', { name: 'Choose your primary company' })).toBeInTheDocument();
    expect(within(leadSelect).getByRole('option', { name: /Alpha Eng/ })).toBeInTheDocument();
    expect(within(leadSelect).getByRole('option', { name: /Beta Tech/ })).toBeInTheDocument();
    expect(within(leadSelect).queryByRole('option', { name: /Gamma Solar/ })).toBeNull();

    await user.selectOptions(leadSelect, 'c-primary');
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/proposals/t-s4-ui/bid-team',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ leadCompanyId: 'c-primary', jvPartnerIds: [] })
        })
      )
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('renders pre-flight strip checks as an accessible non-blocking region', () => {
    render(<StudioPreflightStrip preflight={warnPreflight} />);
    const strip = screen.getByRole('region', { name: 'Proposal pre-flight checks' });
    expect(strip).toHaveTextContent('Lead bidder:');
    expect(strip).toHaveTextContent('JV partners:');
    expect(strip).toHaveTextContent('Vault cards:');
    expect(strip).toHaveTextContent('RFP docs:');
    expect(strip).toHaveTextContent('Registrations:');
  });

  it('renders bid-team bar & pre-flight strip inside ProposalStudioSection without disabling generation buttons (G-11)', async () => {
    const user = userEvent.setup();
    const okPreflight: StudioPreflightSummary = {
      ...warnPreflight,
      ready: true,
      hasPrimaryCompany: true,
      leadCompany: {
        id: 'c-primary',
        shortName: 'Alpha Eng',
        legalName: 'Alpha Engineering Pvt Ltd',
        role: 'own_primary'
      },
      jvPartners: [{ id: 'c-jv', shortName: 'Gamma Solar', legalName: 'Gamma Solar JV' }],
      verifiedCardsCount: 3,
      indexedDocsCount: 2,
      checks: [
        { key: 'lead_bidder', status: 'ok', label: 'Lead bidder', detail: 'Alpha Eng' },
        { key: 'jv_partners', status: 'ok', label: 'JV partners', detail: 'Gamma Solar' },
        { key: 'vault_cards', status: 'ok', label: 'Vault cards', detail: '3 verified cards' },
        { key: 'rfp_docs', status: 'ok', label: 'RFP docs', detail: '2 indexed docs' },
        {
          key: 'registrations',
          status: 'ok',
          label: 'Registrations',
          detail: 'All recorded registrations are current.'
        }
      ]
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/proposals/t-s4-ui' && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          json: async () => ({
            forms: [],
            drafts: [],
            snapshots: [],
            bidTeam: [{ company_id: 'c-primary', role: 'lead' }],
            companies,
            preflight: warnPreflight
          })
        };
      }
      if (url === '/api/proposals/t-s4-ui/bid-team' && init?.method === 'PUT') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            bidTeam: [
              { company_id: 'c-primary', role: 'lead' },
              { company_id: 'c-jv', role: 'jv_partner' }
            ],
            preflight: okPreflight
          })
        };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch);

    render(<ProposalStudioSection tender={sampleTender} />);

    const strip = await screen.findByTestId('studio-preflight-strip');
    expect(strip).toHaveTextContent('Choose your primary company');

    // Non-blocking: generation buttons stay enabled even when warnings are present (G-11)
    expect(screen.getByRole('button', { name: /Pack 1: Go\/No-Go/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Pack 3: Technical Proposal/i })).toBeEnabled();

    // Selecting JV partner chip saves immediately and updates pre-flight strip
    await user.click(screen.getByLabelText('JV partner Gamma Solar'));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/proposals/t-s4-ui/bid-team',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ leadCompanyId: 'c-primary', jvPartnerIds: ['c-jv'] })
        })
      )
    );
    await waitFor(() => expect(screen.getByTestId('studio-preflight-strip')).toHaveTextContent('Gamma Solar'));
  });
});
