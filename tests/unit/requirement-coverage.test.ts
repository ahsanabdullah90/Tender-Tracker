import { describe, expect, it } from 'vitest';
import {
  autoStatus,
  buildMatrixRows,
  contentWords,
  findEvidence,
  findSection,
  splitDraftSections,
  summarizeMatrix,
  type CoverageCard
} from '../../src/server/domain/requirementCoverage.js';
import type { TenderRequirement } from '../../src/shared/requirementTypes.js';

const req = (over: Partial<TenderRequirement> = {}): TenderRequirement => ({
  id: 'r1',
  tender_id: 't1',
  kind: 'requirement',
  category: 'technical',
  text: 'The bidder shall describe the quality assurance plan for field surveys',
  mandatory: true,
  points: null,
  source: 'RFP.pdf p.12',
  sort_order: 0,
  status_override: null,
  note: '',
  from_earlier: false,
  scoring: null,
  bands: [],
  score_unit: null,
  per_item_marks: null,
  per_item_cap: null,
  bands_unread: [],
  scoring_by_hand: false,
  ...over
});

const card = (over: Partial<CoverageCard> = {}): CoverageCard => ({
  id: 'k1',
  card_type: 'statutory_proof',
  title: 'NTN Certificate',
  fields: {},
  ...over
});

describe('draft sections', () => {
  it('splits markdown by headings and drops empty sections', () => {
    const sections = splitDraftSections(
      '# Title\nintro text\n## Methodology\nWe run field surveys with a quality plan.\n## Empty\n\n### Team\nLeader and experts'
    );
    expect(sections.map(s => s.title)).toEqual(['Title', 'Methodology', 'Team']);
  });

  it('reads words without filler and with simple stems', () => {
    expect(contentWords('The bidder shall submit surveys and plans')).toEqual(['survey', 'plan']);
  });
});

describe('finding the section that answers a requirement', () => {
  const sections = splitDraftSections(
    '## Quality assurance\nOur quality assurance plan covers field surveys, review and sign-off.\n## Team\nThe team leader and engineers.'
  );

  it('picks the section that carries the requirement wording', () => {
    const found = findSection(req(), sections);
    expect(found.section).toBe('Quality assurance');
    expect(found.score).toBeGreaterThanOrEqual(0.6);
  });

  it('finds nothing when no section talks about it', () => {
    expect(findSection(req({ text: 'Bid security of PKR 2 million in pay order' }), sections).score).toBeLessThan(0.3);
  });
});

describe('evidence from the Vault', () => {
  it('offers a verified statutory card for a registration line', () => {
    const ev = findEvidence(req({ text: 'Valid NTN registration certificate' }), [card()], []);
    expect(ev).toEqual([{ kind: 'card', id: 'k1', label: 'NTN Certificate' }]);
  });

  it('offers project cards for a similar-experience line and people for a team line', () => {
    const projects = findEvidence(
      req({ text: 'Experience of three similar water supply projects' }),
      [card({ id: 'p1', card_type: 'project_credential', title: 'Water supply study' })],
      []
    );
    expect(projects[0].id).toBe('p1');
    const people = findEvidence(
      req({ text: 'Key personnel: a team leader with a masters degree' }),
      [],
      [{ id: 'pe1', full_name: 'Ayesha Khan', role_titles: ['Team Leader'], degree_titles: ['MSc Hydrology'] }]
    );
    expect(people[0]).toEqual({ kind: 'person', id: 'pe1', label: 'Ayesha Khan' });
  });

  it('does not attach unrelated cards', () => {
    expect(findEvidence(req({ text: 'Validity of the bid for 120 days' }), [card()], [])).toEqual([]);
  });
});

describe('evidence must really match the line (S1-3)', () => {
  const people = [
    { id: 'pe1', full_name: 'Ayesha Khan', role_titles: ['Team Leader'], degree_titles: ['MSc Hydrology'] },
    { id: 'pe2', full_name: 'Bilal Ahmed', role_titles: ['Procurement Officer'], degree_titles: ['BBA'] }
  ];

  it('a person backs a team line only when they match its position or subject', () => {
    const ev = findEvidence(req({ text: 'Key personnel: a hydrology expert with a masters degree' }), [], people);
    expect(ev.map(e => e.id)).toEqual(['pe1']);
    expect(findEvidence(req({ text: 'Key personnel: a structural engineer' }), [], people)).toEqual([]);
  });

  it('a project card backs an experience line only when they share a subject word', () => {
    const roads = card({ id: 'p1', card_type: 'project_credential', title: 'Rural roads rehabilitation' });
    expect(findEvidence(req({ text: '3 similar projects of PKR 50 million in 5 years' }), [roads], [])).toEqual([]);
    expect(findEvidence(req({ text: 'Three similar road projects in the last 5 years' }), [roads], [])).toHaveLength(1);
  });
});

describe('status', () => {
  it('is covered, partial or missing from the section score and the evidence', () => {
    expect(autoStatus(0.7, 0, 'technical')).toBe('covered');
    expect(autoStatus(0.4, 1, 'technical')).toBe('covered');
    expect(autoStatus(0.4, 0, 'technical')).toBe('partial');
    expect(autoStatus(0, 1, 'technical')).toBe('partial');
    expect(autoStatus(0.1, 0, 'technical')).toBe('missing');
  });

  it('never computes evidence alone, or any eligibility line, as covered', () => {
    expect(autoStatus(0, 3, 'technical')).toBe('partial');
    expect(autoStatus(0, 1, 'eligibility')).toBe('partial');
    expect(autoStatus(0.9, 2, 'eligibility')).toBe('partial');
  });

  it('lets the operator status win and counts the rows', () => {
    const rows = buildMatrixRows({
      requirements: [req(), req({ id: 'r2', text: 'Bid security of PKR 2 million', status_override: 'covered' })],
      sections: splitDraftSections('## Quality\nquality assurance plan for field surveys'),
      cards: [],
      people: []
    });
    expect(rows[0]).toMatchObject({ auto_status: 'covered', status: 'covered', section: 'Quality' });
    expect(rows[1]).toMatchObject({ auto_status: 'missing', status: 'covered', section: null });
    expect(summarizeMatrix(rows)).toEqual({ covered: 2, partial: 0, missing: 0, total: 2 });
  });
});
