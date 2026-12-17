// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DetailOverview } from '../../src/client/components/inbox/DetailOverview';
import { getTenderDocProcessingState } from '../../src/client/components/inbox/detailHelpers';
import { DEFAULT_PRIORITY_WEIGHTS, type PriorityModelStatus } from '../../src/shared/priorityModel';
import type { Tender } from '../../src/shared/types';

const NOW = Date.parse('2026-12-17T06:00:00Z');

function makeTender(overrides: Partial<Tender> = {}): Tender {
  return {
    id: 'tender-2b-test',
    canonical_id: 'canon-2b-test',
    reference_no: 'REF-2B',
    title: 'ECE Teacher Training & LMS Rollout',
    organization: 'UNESCO',
    portal_id: 'ungm',
    portal_name: 'UNGM',
    direct_url: 'https://example.org/tender/2b',
    secondary_sources: [],
    domain_tracks: ['Curriculum, teaching & assessment'],
    matched_keywords: ['teacher training'],
    match_score: 75,
    publish_date: '2026-12-15',
    closing_date: new Date(NOW + 10 * 86_400_000).toISOString(),
    closing_date_formatted: '10 days left',
    estimated_value: null,
    location: 'Islamabad',
    description: 'Teacher training and LMS deployment.',
    cached_dossiers: [],
    has_corrigendum: 0,
    pipeline_status: 'New Opportunity',
    fit_score: 88,
    fit_sector: 'Education',
    fit_work_type: 'Consultancy',
    ...overrides
  } as Tender;
}

const ACTIVE_MODEL: PriorityModelStatus = {
  enabled: true,
  active: true,
  confidence: 0.9,
  minSamples: 10,
  minPerClass: 3,
  totalDecisions: 40,
  positiveDecisions: 16,
  negativeDecisions: 24,
  cvAccuracy: 0.85,
  cvAuc: 0.88,
  trainedAt: '2026-12-17T05:00:00Z',
  resetAt: null,
  weights: { ...DEFAULT_PRIORITY_WEIGHTS },
  affinities: {
    tracks: {},
    portals: {},
    organizations: { unesco: 8 },
    keywords: {},
    valueSlope: 0,
    fitSlope: 3,
    fitSectors: { education: 5 },
    fitWorkTypes: { consultancy: 4 }
  },
  topBoosts: [],
  topPenalties: []
};

describe('DetailOverview Priority explanation (2B)', () => {
  const noop = () => {};

  it('renders Why ranked here with learned drivers for Inbox tenders', () => {
    const tender = makeTender();
    render(
      <DetailOverview
        tender={tender}
        docState={getTenderDocProcessingState(tender)}
        priorityModel={ACTIVE_MODEL}
        now={NOW}
        analyzing={false}
        fetchingDocs={false}
        uploadingFile={false}
        notes=""
        noteState="idle"
        onAnalyzeWithAi={noop}
        onTenderSaved={noop}
        onStatusMessage={noop}
        onUploadFile={vi.fn()}
        onNotesChange={noop}
        onNotesBlur={noop}
      />
    );

    const block = screen.getByTestId('priority-explanation');
    expect(block.textContent).toContain('Why ranked here');
    expect(block.textContent).toContain('Learned');
    expect(block.textContent).toContain('AI fit 88');
    expect(block.textContent).toContain('Buyer you often track');
  });

  it('hides Why ranked here for Pipeline (non-Inbox) tenders', () => {
    const tender = makeTender({ pipeline_status: 'Submitted' });
    render(
      <DetailOverview
        tender={tender}
        docState={getTenderDocProcessingState(tender)}
        priorityModel={ACTIVE_MODEL}
        now={NOW}
        analyzing={false}
        fetchingDocs={false}
        uploadingFile={false}
        notes=""
        noteState="idle"
        onAnalyzeWithAi={noop}
        onTenderSaved={noop}
        onStatusMessage={noop}
        onUploadFile={vi.fn()}
        onNotesChange={noop}
        onNotesBlur={noop}
      />
    );

    expect(screen.queryByTestId('priority-explanation')).toBeNull();
  });
});
