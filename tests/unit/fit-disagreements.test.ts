import { describe, expect, it } from 'vitest';
import {
  classifyFitDisagreement,
  summarizeFitDisagreements,
  type EvaluatedFitDecision
} from '../../src/server/domain/fitDisagreements.js';

function makeDecision(overrides: Partial<EvaluatedFitDecision> = {}): EvaluatedFitDecision {
  return {
    tenderId: 't-1',
    title: 'Sample Tender',
    organization: 'Education Department',
    portalName: 'PPRA',
    decision: 'track',
    decidedAt: '2026-12-10T10:00:00.000Z',
    fitScore: 80,
    fitReason: 'Strong match',
    fitSector: 'Education',
    fitWorkType: 'Consultancy',
    ...overrides
  };
}

describe('classifyFitDisagreement', () => {
  it('flags false negatives when operator tracks/watches/keeps a tender scored below the Inbox line', () => {
    expect(classifyFitDisagreement('track', 59)).toBe('false_negative');
    expect(classifyFitDisagreement('watch', 30)).toBe('false_negative');
    expect(classifyFitDisagreement('keep', 0)).toBe('false_negative');
    expect(classifyFitDisagreement('track', 60)).toBe('agreed');
  });

  it('flags false positives when operator passes a tender scored on the Inbox line or higher', () => {
    expect(classifyFitDisagreement('pass', 60)).toBe('false_positive');
    expect(classifyFitDisagreement('pass', 92)).toBe('false_positive');
    expect(classifyFitDisagreement('pass', 59)).toBe('agreed');
  });

  it('ignores restore and unknown decision kinds', () => {
    expect(classifyFitDisagreement('restore', 20)).toBe('ignored');
    expect(classifyFitDisagreement('other', 95)).toBe('ignored');
  });

  it('ignores operational pass reasons while keeping scope/eligibility pass reasons', () => {
    expect(classifyFitDisagreement('pass', 85, 'Deadline too tight')).toBe('ignored');
    expect(classifyFitDisagreement('pass', 85, 'No JV partner')).toBe('ignored');
    expect(classifyFitDisagreement('pass', 85, 'Duplicate / closed')).toBe('ignored');
    expect(classifyFitDisagreement('pass', 85, 'Out of scope')).toBe('false_positive');
    expect(classifyFitDisagreement('pass', 85, 'Not eligible / gap')).toBe('false_positive');
    expect(classifyFitDisagreement('pass', 85, 'Out of scope — No JV partner')).toBe('false_positive');
  });
});

describe('summarizeFitDisagreements', () => {
  it('deduplicates by tender keeping latest decision, computes agreement rate, and ranks sectors', () => {
    const rows: EvaluatedFitDecision[] = [
      // t-1 initially passed at 80, later tracked at 80 -> agreed!
      makeDecision({ tenderId: 't-1', decision: 'pass', fitScore: 80, decidedAt: '2026-12-01T10:00:00.000Z' }),
      makeDecision({ tenderId: 't-1', decision: 'track', fitScore: 80, decidedAt: '2026-12-02T10:00:00.000Z' }),
      // t-2 false negative in Education
      makeDecision({
        tenderId: 't-2',
        decision: 'track',
        fitScore: 35,
        fitSector: 'Education',
        decidedAt: '2026-12-03T10:00:00.000Z'
      }),
      // t-3 & t-4 false positives in Buildings & Civil
      makeDecision({
        tenderId: 't-3',
        decision: 'pass',
        fitScore: 78,
        fitSector: 'Buildings & Civil',
        decidedAt: '2026-12-04T10:00:00.000Z'
      }),
      makeDecision({
        tenderId: 't-4',
        decision: 'pass',
        fitScore: 85,
        fitSector: 'Buildings & Civil',
        decidedAt: '2026-12-05T10:00:00.000Z'
      }),
      // restore ignored
      makeDecision({ tenderId: 't-5', decision: 'restore', fitScore: 10, decidedAt: '2026-12-06T10:00:00.000Z' })
    ];

    const all = summarizeFitDisagreements(rows);
    expect(all.totalEvaluated).toBe(4);
    expect(all.agreed).toBe(1);
    expect(all.agreementRate).toBe(0.25);
    expect(all.falseNegatives).toBe(1);
    expect(all.falsePositives).toBe(2);
    expect(all.topSectors).toEqual([
      { sector: 'Buildings & Civil', falseNegatives: 0, falsePositives: 2 },
      { sector: 'Education', falseNegatives: 1, falsePositives: 0 }
    ]);
    expect(all.items.map(i => i.tenderId)).toEqual(['t-4', 't-3', 't-2']);

    const fnOnly = summarizeFitDisagreements(rows, { kind: 'false_negative', limit: 10 });
    expect(fnOnly.items.map(i => i.tenderId)).toEqual(['t-2']);
  });

  it('returns null agreementRate when no evaluated decisions exist', () => {
    const empty = summarizeFitDisagreements([]);
    expect(empty.totalEvaluated).toBe(0);
    expect(empty.agreementRate).toBeNull();
    expect(empty.items).toEqual([]);
  });

  it('excludes operational passes from summary counts and keeps passReason on scope disagreements', () => {
    const res = summarizeFitDisagreements([
      makeDecision({ tenderId: 't-op', decision: 'pass', fitScore: 88, passReason: 'Deadline too tight' }),
      makeDecision({ tenderId: 't-sc', decision: 'pass', fitScore: 88, passReason: 'Out of scope — roads' })
    ]);
    expect(res.totalEvaluated).toBe(1);
    expect(res.falsePositives).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ tenderId: 't-sc', passReason: 'Out of scope — roads' });
  });
});
