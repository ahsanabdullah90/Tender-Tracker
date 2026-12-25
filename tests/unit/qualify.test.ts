import { describe, expect, it } from 'vitest';
import { buildQualifyReport, type QualifyInput } from '../../src/server/domain/qualifyReport.js';
import { passMarkOf } from '../../src/server/domain/qualifyPassMark.js';
import { marksFor, nextStep, thresholdOf } from '../../src/server/domain/qualifyRules.js';
import type { FirmFact } from '../../src/shared/factTypes.js';
import type { FirmProject } from '../../src/shared/firmProjects.js';
import type { MatrixRow } from '../../src/shared/requirementTypes.js';

// explicit-now: every date below is compared with this day, never with the clock.
const TODAY = '2026-06-30';

let next = 0;
const row = (patch: Partial<MatrixRow>): MatrixRow => ({
  id: `r${++next}`,
  tender_id: 't1',
  kind: 'criterion',
  category: 'technical',
  text: 'Criterion',
  mandatory: true,
  points: 10,
  source: 'RFP.pdf p.3',
  sort_order: next,
  scoring: 'counted',
  bands: [],
  score_unit: null,
  per_item_marks: null,
  per_item_cap: null,
  bands_unread: [],
  scoring_by_hand: false,
  status_override: null,
  note: '',
  from_earlier: false,
  auto_status: 'missing',
  status: 'missing',
  section: null,
  evidence: [],
  ...patch
});

const fact = (patch: Partial<FirmFact>): FirmFact =>
  ({
    id: `f${++next}`,
    company_id: 'c1',
    fact_key: 'years_in_business',
    label: 'Years in business',
    value_number: 9,
    value_text: null,
    unit: 'years',
    period_year: 2025,
    period_start: null,
    completion: 'not_applicable',
    proof_item_id: 'k1',
    proof_page: '2',
    proof_title: 'Incorporation certificate',
    confirmed_at: '2026-01-01',
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
    ...patch
  }) as FirmFact;

const project = (patch: Partial<FirmProject>) =>
  ({
    id: `p${++next}`,
    company_id: 'c1',
    title: 'Student assessment services',
    client: 'Example Board',
    sector: 'Education',
    description: 'Assessment of students',
    start_date: '2023-01-01',
    end_date: '2024-01-01',
    value_pkr: 60_000_000,
    certificate_item_id: 'k2',
    ...patch
  }) as FirmProject;

const input = (rows: MatrixRow[], patch: Partial<QualifyInput['ctx']> = {}): QualifyInput => ({
  tenderId: 't1',
  tenderTitle: 'Student assessment services',
  rows,
  ctx: {
    companies: [{ id: 'c1', name: 'EA', turnover: 'PKR 80 million' }],
    facts: [],
    projects: [],
    proofTitle: id => (id ? 'Completion certificate' : null),
    today: TODAY,
    ...patch
  },
  eligibility: null
});

const perItem = { bands: [], score_unit: 'contracts' as const, per_item_marks: 4, per_item_cap: null };
const touching = {
  points: 5,
  bands: [
    { min: 1, max: 5, points: 3 },
    { min: 5, max: 10, points: 5 }
  ],
  score_unit: 'years' as const,
  per_item_marks: null,
  per_item_cap: null
};

describe('qualify marking rules (EX-1b)', () => {
  it('caps a per-item rule with no cap at the line’s own marks', () => {
    expect(marksFor(6, { ...perItem, points: 10 }, 'strict').points).toBe(10);
    expect(marksFor(2, { ...perItem, points: 10 }, 'strict').points).toBe(8);
  });

  it('keeps the last band for a figure above it, and says so', () => {
    const marks = marksFor(14, touching, 'strict');
    expect(marks.points).toBe(5);
    expect(marks.flags.join(' ')).toContain('above the last band');
  });

  it('takes the lower band where two touch and still shows the next gain', () => {
    expect(marksFor(5, touching, 'strict').points).toBe(3);
    expect(marksFor(5, touching, 'accepted').points).toBe(5);
    expect(nextStep(5, touching)).toEqual({ gap: 1, points: 5 });
  });

  it('uses both the bands and the per-item rule and flags the line', () => {
    const both = { ...touching, per_item_marks: 0.5 };
    expect(marksFor(8, both, 'strict').points).toBe(4);
    expect(marksFor(8, both, 'accepted').points).toBe(5);
    expect(marksFor(8, both, 'strict').flags.join(' ')).toContain('both bands and a per-item rule');
  });

  it('reads a plain threshold and leaves unclear wording alone', () => {
    expect(thresholdOf('The firm must have at least five (5) years of experience')).toMatchObject({ min: 5 });
    expect(thresholdOf('Average annual turnover of PKR 50 million')).toMatchObject({
      source: 'turnover',
      min: 50_000_000
    });
    expect(thresholdOf('At least 3 similar assignments in the last 5 years')).toMatchObject({
      source: 'projects',
      min: 3
    });
    expect(thresholdOf('Team leader with at least 10 years of experience')).toBeNull();
    expect(thresholdOf('The bidder shall submit a work plan')).toBeNull();
    expect(thresholdOf('Submit 3 copies of the project proposal')).toBeNull();
  });

  it('reads a pass mark given in marks or as a percentage', () => {
    const read = (text: string, total: number) => passMarkOf([{ text }], total).pass?.marks ?? null;
    expect(read('Minimum technical score required is 70 marks', 100)).toBe(70);
    expect(read('Pass mark: 70%', 700)).toBe(490);
    expect(read('Submit three copies', 100)).toBeNull();
    expect(read('Bid security of 2% is required to qualify', 100)).toBeNull();
  });
});

describe('qualify report (EX-1b)', () => {
  const years = () =>
    row({
      text: 'Years the firm has been in business',
      points: 5,
      bands: touching.bands,
      score_unit: 'years'
    });

  it('counts proven and accepted marks apart, and judged marks apart from counted', () => {
    const report = buildQualifyReport(
      input(
        [
          years(),
          row({ text: 'Approach and methodology', scoring: 'judged', points: 15 }),
          row({ text: 'Minimum technical score required is 12 marks', kind: 'requirement', points: null })
        ],
        { facts: [fact({ proof_item_id: null, proof_title: null })] }
      )
    );
    expect(report.totals).toMatchObject({
      marks: 20,
      counted: 5,
      judged: 15,
      judged_share: 75,
      strict: 0,
      accepted: 5
    });
    expect(report.pass_mark?.marks).toBe(12);
    expect(report.verdict).toBe('unknown');
    expect(report.criteria[0].claims[0]).toMatchObject({ counts_strict: false, counts_accepted: true });
    expect(report.criteria[0]).toMatchObject({ strict_band: 'no record with proof on file', next: null });
  });

  it('counts a project strictly only when finished, similar, big enough and certified', () => {
    const report = buildQualifyReport(
      input(
        [
          row({
            kind: 'requirement',
            category: 'eligibility',
            text: 'At least 2 similar assessment assignments of PKR 50 million in the last 5 years'
          })
        ],
        {
          projects: [
            project({}),
            project({ title: 'Student assessment pilot', certificate_item_id: null }),
            project({ title: 'Road repair', sector: 'Roads', description: 'Asphalt', client: 'Highways' })
          ]
        }
      )
    );
    const [line] = report.conditions;
    expect(line.result).toBe('claimed');
    expect(line.claims.map(c => c.counts_strict)).toEqual([true, false]);
    expect(report.reasons.join(' ')).toContain('lack proof on file');
  });

  it('asks for a partner when turnover falls short, and leaves out lines from an earlier reading', () => {
    const report = buildQualifyReport(
      input([
        row({ kind: 'requirement', category: 'eligibility', text: 'Annual turnover of PKR 200 million' }),
        row({ ...years(), from_earlier: true })
      ])
    );
    expect(report.conditions[0].result).toBe('fail');
    expect(report.verdict).toBe('partner');
    expect(report.criteria).toHaveLength(0);
    expect(report.earlier_lines).toBe(1);
  });

  it('says skip when an age condition fails', () => {
    const report = buildQualifyReport(
      input([row({ kind: 'requirement', category: 'eligibility', text: 'Firm in business for at least 15 years' })], {
        facts: [fact({})]
      })
    );
    expect(report.conditions[0].result).toBe('fail');
    expect(report.verdict).toBe('skip');
  });

  it('never says bid for a team with no records', () => {
    const mark = row({ text: 'Pass mark 70 marks', kind: 'requirement', points: null });
    const judged = row({ text: 'Approach and methodology', scoring: 'judged', points: 100 });
    const report = buildQualifyReport(input([judged, years(), mark]));
    expect(report.criteria[1]).toMatchObject({ strict: null, accepted: null });
    expect(report.verdict).toBe('check');
  });

  const condition = (text: string) => row({ kind: 'requirement', category: 'eligibility', text });
  const counted = () => [years(), row({ text: 'Pass mark 3 marks', kind: 'requirement', points: null })];

  it('says bid only when every condition is met with proof and the proven marks reach the pass mark', () => {
    const met = condition('Firm in business for at least 5 years');
    const facts = [fact({})];
    expect(buildQualifyReport(input([met, ...counted()], { facts })).verdict).toBe('bid');
    const open = condition('The firm shall have a sound reputation');
    expect(buildQualifyReport(input([met, open, ...counted()], { facts })).verdict).toBe('check');
  });

  it('takes turnover as proven from the company record, and leaves another currency to be checked', () => {
    const report = buildQualifyReport(
      input([condition('Annual turnover of PKR 50 million'), condition('Turnover of at least USD 1 million')])
    );
    expect(report.conditions.map(c => c.result)).toEqual(['pass', 'check']);
    expect(report.conditions[0].claims[0].value).toBe('PKR 80,000,000');
  });

  it('does not take work for a government client as similar, and tests both amounts', () => {
    const report = buildQualifyReport(
      input([condition('At least 1 similar assignment with government departments')], {
        projects: [project({ title: 'Road repair', sector: 'Roads', description: 'Asphalt', client: 'Education dept' })]
      })
    );
    expect(report.conditions[0].result).not.toBe('pass');
    const two = buildQualifyReport(
      input([condition('At least 1 similar assignment of PKR 100 million or above, max PKR 500 million')], {
        projects: [project({ value_pkr: 2_000_000 })]
      })
    );
    expect(two.conditions[0].result).toBe('check');
  });

  it('asks the projects of a combined value to reach it together', () => {
    const line = condition(
      'Completed at least 2 similar assessment assignments with a combined value of PKR 100 million'
    );
    const result = (value_pkr: number) =>
      buildQualifyReport(input([line], { projects: [project({ value_pkr }), project({ value_pkr })] })).conditions[0]
        .result;
    expect(result(60_000_000)).toBe('pass');
    expect(result(40_000_000)).toBe('fail');
  });

  const judged = (text: string, points: number, page = 3) =>
    row({ text, points, scoring: 'judged', source: `RFP.pdf p.${page}` });

  it('does not count a heading with its parts, or a price line, as technical marks', () => {
    const report = buildQualifyReport(
      input([
        row({ text: 'Experience of the firm', scoring: null, points: 30 }),
        judged('Similar assignments', 10),
        judged('Field staff', 20),
        judged('Approach and methodology', 70, 6),
        row({ text: 'Financial proposal', scoring: null, points: 20, category: 'financial' })
      ])
    );
    expect(report.totals.marks).toBe(100);
    expect(report.price_lines).toBe(1);
    expect(report.criteria[0].flags[0]).toContain('not counted again');
  });

  it('keeps every line of a sheet where two lines only happen to add up to another', () => {
    const report = buildQualifyReport(
      input([
        judged('Methodology', 30, 1),
        judged('Work plan', 20, 1),
        judged('Team', 10, 1),
        judged('Presentation', 30, 5),
        row({ text: 'Years the firm has been in business', points: 10, source: 'RFP.pdf p.5' }),
        row({ text: 'Pass mark 70 marks', kind: 'requirement', points: null })
      ])
    );
    expect(report.totals.marks).toBe(100);
    expect(report.verdict).not.toBe('skip');
    expect(report.criteria[0].flags[0]).toContain('counted twice');
  });

  it('leaves a bare pass figure under half of the marks to be checked', () => {
    const line = [{ text: 'Minimum technical score 70' }];
    expect(passMarkOf(line, 700)).toEqual({ pass: null, doubt: line[0].text });
    expect(passMarkOf(line, 100).pass?.marks).toBe(70);
  });

  it('says how many judged marks are needed when every condition is met', () => {
    const report = buildQualifyReport(
      input(
        [
          condition('Firm in business for at least 5 years'),
          years(),
          judged('Approach and methodology', 95),
          row({ text: 'Pass mark 70 marks', kind: 'requirement', points: null })
        ],
        { facts: [fact({})] }
      )
    );
    expect(report.verdict).toBe('can_pass');
    expect(report.needs_judged).toEqual({ needed: 65, of: 95, thin: false });
  });

  it('calls a pass very thin, and advises against it, above 80% of the judged marks', () => {
    // 5 marks are proven, so the pass mark less 5 has to come from 100 judged marks.
    const report = (pass: number) =>
      buildQualifyReport(
        input(
          [
            condition('Firm in business for at least 5 years'),
            years(),
            judged('Approach and methodology', 100),
            row({ text: `Pass mark ${pass} marks`, kind: 'requirement', points: null })
          ],
          { facts: [fact({})] }
        )
      );
    expect(report(85).needs_judged).toEqual({ needed: 80, of: 100, thin: false });
    expect(report(86).needs_judged).toEqual({ needed: 81, of: 100, thin: true });
    expect(report(86).reasons.join(' ')).toContain('bidding is not advised');
  });
});
