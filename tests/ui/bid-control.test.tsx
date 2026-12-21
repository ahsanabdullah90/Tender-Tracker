import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BidChecklistSection } from '../../src/client/components/inbox/BidChecklistSection';
import { BidMilestonesSection } from '../../src/client/components/inbox/BidMilestonesSection';
import { Board as PipelineBoard } from '../../src/client/components/pipeline/PipelineBoard';
import { UpcomingMilestonesCard } from '../../src/client/components/today/UpcomingMilestonesCard';
import { AlertsNavProvider } from '../../src/client/components/alerts/AlertsContext';
import type { Tender } from '../../src/shared/types';

function makeTender(overrides: Partial<Tender> = {}): Tender {
  return {
    id: 't-ui-1',
    canonical_id: 'c-1',
    reference_no: 'REF-1',
    title: 'Smart Classroom Rollout',
    organization: 'HED KP',
    portal_id: 'kppra',
    portal_name: 'KPPRA',
    direct_url: 'https://portalkp.eprocure.gov.pk/#/tenders/Epadtenders',
    secondary_sources: [],
    domain_tracks: ['EdTech'],
    matched_keywords: ['smart'],
    match_score: 90,
    publish_date: '2026-12-10T06:00:00.000Z',
    closing_date: '2026-12-28T06:00:00.000Z',
    closing_date_formatted: '28 Dec 2026, 11:00 AM',
    estimated_value: null,
    location: null,
    description: '',
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'Preparing Bid',
    status_notes: '',
    is_bookmarked: 0,
    viewed: 1,
    created_at: '2026-12-10T06:00:00.000Z',
    updated_at: '2026-12-10T06:00:00.000Z',
    checklist_summary: { total: 3, ready: 2, inProgress: 0, needed: 1, na: 0 },
    ...overrides
  };
}

describe('Phase 2 Bid Control Center UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders BidChecklistSection and updates status + adds custom item', async () => {
    const user = userEvent.setup();
    vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/checklist') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'ci-1',
                tender_id: 't-ui-1',
                category: 'form',
                title: 'TECH-1 Profile',
                source_ref: 'TECH-1',
                status: 'needed',
                linked_file: null,
                due_at: null,
                sort_order: 0,
                created_at: '2026-12-14',
                updated_at: '2026-12-14'
              }
            ],
            summary: { total: 1, ready: 0, inProgress: 0, needed: 1, na: 0 }
          })
        );
      }
      if (url.endsWith('/checklist/ci-1') && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            item: {
              id: 'ci-1',
              tender_id: 't-ui-1',
              category: 'form',
              title: 'TECH-1 Profile',
              source_ref: 'TECH-1',
              status: 'ready',
              linked_file: null,
              due_at: null,
              sort_order: 0,
              created_at: '2026-12-14',
              updated_at: '2026-12-14'
            },
            summary: { total: 1, ready: 1, inProgress: 0, needed: 0, na: 0 }
          })
        );
      }
      if (url.endsWith('/checklist') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            item: {
              id: 'ci-2',
              tender_id: 't-ui-1',
              category: 'custom',
              title: 'Audited Financials',
              source_ref: null,
              status: 'needed',
              linked_file: null,
              due_at: null,
              sort_order: 1,
              created_at: '2026-12-14',
              updated_at: '2026-12-14'
            },
            summary: { total: 2, ready: 1, inProgress: 0, needed: 1, na: 0 }
          }),
          { status: 201 }
        );
      }
      return new Response('{}');
    });

    render(<BidChecklistSection tenderId="t-ui-1" />);
    expect(await screen.findByText('TECH-1 Profile')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Status for TECH-1 Profile'), 'ready');
    await waitFor(() => expect(screen.getByText('1/1 ready')).toBeInTheDocument());

    await user.type(screen.getByLabelText('New checklist item'), 'Audited Financials');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Audited Financials')).toBeInTheDocument();
    expect(screen.queryByTestId('bid-checklist-expiry-warnings')).toBeNull();
  });

  it('shows a non-blocking expiry warning banner on BidChecklistSection when registrations are expired or expiring soon', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith('/checklist')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'ci-1',
                tender_id: 't-ui-1',
                category: 'form',
                title: 'TECH-1 Profile',
                source_ref: 'TECH-1',
                status: 'needed',
                linked_file: null,
                due_at: null,
                sort_order: 0,
                created_at: '2026-12-14',
                updated_at: '2026-12-14'
              }
            ],
            summary: { total: 1, ready: 0, inProgress: 0, needed: 1, na: 0 },
            expiryWarnings: {
              warnings: [
                {
                  companyId: 'c1',
                  companyShortName: 'DNK',
                  companyRole: 'own_primary',
                  registrationId: 'r1',
                  authorityLabel: 'PEC',
                  regNo: 'PEC-77',
                  validUntil: '2026-12-10',
                  daysLeft: -5,
                  severity: 'expired'
                }
              ],
              expiredCount: 1,
              expiringSoonCount: 0
            }
          })
        );
      }
      return new Response('{}');
    });

    render(<BidChecklistSection tenderId="t-ui-1" />);
    const banner = await screen.findByTestId('bid-checklist-expiry-warnings');
    expect(banner).toHaveTextContent('Expired registration on bid team');
    expect(banner).toHaveTextContent('DNK: PEC (PEC-77)');
    expect(banner).toHaveTextContent('Expired 5 days ago');
    // Checklist controls stay enabled (non-blocking)
    expect(screen.getByLabelText('Status for TECH-1 Profile')).toBeEnabled();
    expect(screen.getByLabelText('New checklist item')).toBeEnabled();
  });

  it('renders BidMilestonesSection, PipelineBoard readiness badge, and UpcomingMilestonesCard', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async input => {
      const url = String(input);
      if (url.includes('/milestones/upcoming')) {
        return new Response(
          JSON.stringify({
            milestones: [
              {
                milestone: {
                  id: 'm-1',
                  tender_id: 't-ui-1',
                  kind: 'pre_bid_meeting',
                  title: 'Pre-bid meeting',
                  due_at: '2026-12-20T06:00:00.000Z',
                  location_or_note: null,
                  source: 'corrigendum',
                  completed_at: null,
                  created_at: '2026-12-14',
                  updated_at: '2026-12-14'
                },
                tender_title: 'Smart Classroom Rollout',
                organization: 'HED KP',
                pipeline_status: 'Preparing Bid'
              }
            ]
          })
        );
      }
      if (url.endsWith('/milestones')) {
        return new Response(
          JSON.stringify({
            milestones: [
              {
                id: 'm-1',
                tender_id: 't-ui-1',
                kind: 'pre_bid_meeting',
                title: 'Pre-bid meeting',
                due_at: '2026-12-20T06:00:00.000Z',
                location_or_note: null,
                source: 'corrigendum',
                completed_at: null,
                created_at: '2026-12-14',
                updated_at: '2026-12-14'
              }
            ]
          })
        );
      }
      return new Response('{}');
    });

    render(<BidMilestonesSection tenderId="t-ui-1" />);
    expect(await screen.findByText('Pre-bid meeting')).toBeInTheDocument();
    expect(screen.getByText('Revised by corrigendum')).toBeInTheDocument();

    render(
      <AlertsNavProvider pending={[]} openAlerts={vi.fn()}>
        <PipelineBoard tenders={[makeTender()]} dragId={null} setDragId={vi.fn()} onOpen={vi.fn()} onMove={vi.fn()} />
      </AlertsNavProvider>
    );
    expect(screen.getByText('2/3 ready')).toBeInTheDocument();

    render(<UpcomingMilestonesCard onOpenTender={vi.fn()} />);
    expect(await screen.findByTestId('today-milestones')).toBeInTheDocument();
  });
});
