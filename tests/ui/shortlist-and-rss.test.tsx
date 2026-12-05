import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TenderRow } from '../../src/client/components/inbox/TenderRow.js';
import { ShortlistAiSettings } from '../../src/client/components/sources/ShortlistAiSettings.js';
import { AddPortalDialog } from '../../src/client/components/sources/portals/AddPortalDialog.js';
import type { Tender } from '../../src/shared/types.js';

describe('Shortlist, Groq & RSS UI Components', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders Fit score chip on TenderRow when shortlist_score is present', () => {
    const tender: Tender = {
      id: 't-fit-1',
      canonical_id: 't-fit-1',
      reference_no: 'REF-55',
      title: 'Solarization of Technical Colleges',
      organization: 'KP-TEVTA',
      portal_id: 'kptevta',
      portal_name: 'KP-TEVTA',
      direct_url: 'https://kptevta.gov.pk/1',
      secondary_sources: [],
      domain_tracks: ['Solar & Clean Energy'],
      matched_keywords: ['solar'],
      match_score: 90,
      publish_date: '2026-12-01',
      closing_date: new Date(Date.now() + 10 * 86400000).toISOString(),
      closing_date_formatted: '14-12-2026',
      estimated_value: null,
      location: 'Peshawar',
      description: 'Solar PV system',
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'New Opportunity',
      status_notes: '',
      is_bookmarked: 0,
      viewed: 0,
      created_at: '2026-12-01',
      updated_at: '2026-12-01',
      shortlist_score: 88,
      shortlist_reason: 'Matches tracked solar history',
      shortlist_source: 'hybrid'
    };

    render(<TenderRow tender={tender} selected={false} unread={true} onSelect={() => undefined} />);
    expect(screen.getByText('Fit 88')).toBeInTheDocument();
  });

  it('renders ShortlistAiSettings status and controls', () => {
    render(
      <ShortlistAiSettings
        storage={{
          total_bytes: 0,
          passed_bytes: 0,
          passed_tenders: 0,
          tenders_with_documents: 0,
          groq_configured: true,
          groq_masked_key: 'gsk_••••9999',
          groq_model: 'llama-3.3-70b-versatile',
          shortlist: {
            embedding: { modelId: 'Xenova/bge-small-en-v1.5', space: 'bge', state: 'ready', onnxPipelineLoaded: true },
            reranker: { modelId: 'Xenova/ms-marco-MiniLM-L-6-v2', state: 'ready', loaded: true, lastError: null },
            personalTraining: { positiveCount: 4, negativeCount: 3, ready: true },
            inboxScoredCount: 2,
            inboxTotalCount: 5,
            aiProvider: {
              groqConfigured: true,
              groqMaskedKey: 'gsk_••••9999',
              groqModel: 'llama-3.3-70b-versatile',
              geminiConfigured: false,
              textAiConfigured: false
            }
          }
        }}
        onMessage={() => undefined}
        onReload={async () => undefined}
      />
    );

    expect(screen.getByRole('button', { name: /Run shortlist now/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save Groq settings/i })).toBeInTheDocument();
    expect(screen.getByText(/Inbox scored: 2\/5/i)).toBeInTheDocument();
  });

  it('offers RSS / Google Alerts feed option in AddPortalDialog', () => {
    render(<AddPortalDialog open={true} onClose={() => undefined} onAddPortal={async () => true} />);
    const accessSelect = screen.getByLabelText(/Access type/i);
    fireEvent.change(accessSelect, { target: { value: 'rss' } });
    expect(screen.getByText(/RSS \/ Atom feed URL/i)).toBeInTheDocument();
  });
});
