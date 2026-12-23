import { describe, expect, it } from 'vitest';
import { buildProjectCriteria, projectWords, rankProjects } from '../../src/server/domain/projectRanking.js';
import type { FirmProject } from '../../src/shared/firmProjects.js';

const TODAY = '2026-12-23'; // explicit-now: handed to the code as its today

function project(extra: Partial<FirmProject> & { id: string; title: string }): FirmProject {
  return {
    company_id: 'c1',
    role: 'lead',
    confirmed_at: '2026-12-01T00:00:00Z',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...extra
  } as FirmProject;
}

describe('buildProjectCriteria (V1)', () => {
  it('reads count, minimum value, funder, province and recency from the clause and tender', () => {
    const c = buildProjectCriteria({
      clause: {
        kind: 'similar_projects',
        requirement: 'At least 3 similar assignments of learning management system development in the last 5 years',
        count: 3,
        minProjectValuePkr: 20_000_000,
        citation: '[rfp.pdf p.18]'
      },
      tenderTitle: 'Consultancy for School Education Reform, World Bank funded, Khyber Pakhtunkhwa'
    });
    expect(c.count).toBe(3);
    expect(c.minValuePkr).toBe(20_000_000);
    expect(c.funder).toBe('World Bank');
    expect(c.province).toBe('Khyber Pakhtunkhwa');
    expect(c.recentYears).toBe(5);
    expect(c.sectorWords).toEqual(expect.arrayContaining(['learning', 'management', 'system', 'education']));
    expect(c.sectorWords).not.toContain('similar');
  });

  it('drops filler words and folds plurals', () => {
    expect(projectWords('The schools and the Assignments of services')).toEqual(['school']);
  });
});

describe('rankProjects (V1)', () => {
  const lms = project({
    id: 'p1',
    title: 'LMS development for provincial teachers',
    sector: 'Education',
    funder: 'World Bank',
    province: 'Khyber Pakhtunkhwa',
    value_pkr: 40_000_000,
    end_date: '2025-06-30',
    certificate_item_id: 'kb1'
  });
  const road = project({
    id: 'p2',
    title: 'Road rehabilitation',
    sector: 'Works',
    value_pkr: 90_000_000,
    end_date: '2025-01-01'
  });
  const small = project({
    id: 'p3',
    title: 'LMS pilot for a school',
    sector: 'Education',
    value_pkr: 2_000_000,
    end_date: '2025-03-01'
  });
  const old = project({
    id: 'p4',
    title: 'LMS rollout',
    sector: 'Education',
    value_pkr: 50_000_000,
    end_date: '2012-03-01'
  });
  const unknown = project({ id: 'p5', title: 'LMS support', sector: 'Education', end_date: '2025-03-01' });

  const criteria = buildProjectCriteria({
    clause: {
      kind: 'similar_projects',
      requirement: 'Similar LMS development assignments in the last 7 years',
      count: 2,
      minProjectValuePkr: 20_000_000,
      citation: null
    },
    tenderTitle: 'LMS for education department World Bank Khyber Pakhtunkhwa'
  });

  it('puts the on-subject project that meets the value first, with plain reasons', () => {
    const result = rankProjects([road, small, lms, old, unknown], criteria, TODAY);
    expect(result.considered).toBe(5);
    expect(result.best[0].project.id).toBe('p1');
    expect(result.best[0].qualifies).toBe(true);
    expect(result.best[0].reasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Same subject'),
        expect.stringContaining('meets the PKR 20M minimum'),
        'Same funder: World Bank',
        'Same province: Khyber Pakhtunkhwa',
        'Completion certificate on file'
      ])
    );
  });

  it('marks projects below the minimum value, without a value, or too old as not qualifying and ranks them after', () => {
    const result = rankProjects([small, old, unknown, lms], { ...criteria, count: 4 }, TODAY);
    const byId = new Map(result.best.map(r => [r.project.id, r]));
    expect(byId.get('p3')?.qualifies).toBe(false);
    expect(byId.get('p3')?.reasons.join(' ')).toContain('below the PKR 20M minimum');
    expect(byId.get('p4')?.qualifies).toBe(false);
    expect(byId.get('p5')?.qualifies).toBe(false);
    expect(byId.get('p5')?.reasons.join(' ')).toContain('Value not recorded');
    expect(result.best[0].project.id).toBe('p1');
    expect(result.best.slice(1).every(r => !r.qualifies)).toBe(true);
  });

  it('returns three to five, one more than the RFP asks for', () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      project({ id: `m${i}`, title: `LMS project ${i}`, value_pkr: 30_000_000, end_date: '2025-01-01' })
    );
    expect(rankProjects(many, { sectorWords: ['lms'], count: 2 }, TODAY).best).toHaveLength(3);
    expect(rankProjects(many, { sectorWords: ['lms'], count: 3 }, TODAY).best).toHaveLength(4);
    expect(rankProjects(many, { sectorWords: ['lms'], count: 9 }, TODAY).best).toHaveLength(5);
    expect(rankProjects(many.slice(0, 2), { sectorWords: ['lms'] }, TODAY).best).toHaveLength(2);
  });

  it('is stable: the most recently finished wins a tie', () => {
    const a = project({ id: 'a', title: 'LMS A', value_pkr: 30_000_000, end_date: '2024-01-01' });
    const b = project({ id: 'b', title: 'LMS B', value_pkr: 30_000_000, end_date: '2025-01-01' });
    expect(rankProjects([a, b], { sectorWords: ['lms'] }, TODAY).best.map(r => r.project.id)).toEqual(['b', 'a']);
  });

  it('does not let a running project, one with no date, or one off the RFP subject count (V1-1)', () => {
    const c = buildProjectCriteria({
      clause: { kind: 'similar_projects', requirement: 'LMS assignments in the last 5 years', count: 1, citation: null }
    });
    const good = project({ id: 'g', title: 'LMS rollout', value_pkr: 30_000_000, end_date: '2025-01-01' });
    const running = project({ id: 'r', title: 'LMS running', value_pkr: 30_000_000, end_date: '2027-06-30' }); // explicit-now: compared with TODAY only
    const undated = project({ id: 'u', title: 'LMS undated', value_pkr: 30_000_000 });
    const offTopic = project({ id: 'o', title: 'Road survey', value_pkr: 90_000_000, end_date: '2025-01-01' });
    const result = rankProjects([offTopic, undated, running, good], { ...c, count: 4 }, TODAY);
    const byId = new Map(result.best.map(r => [r.project.id, r]));
    expect(byId.get('g')).toMatchObject({ qualifies: true, similar: true });
    expect(byId.get('r')).toMatchObject({ qualifies: false, similar: true });
    expect(byId.get('r')?.reasons).toContain('Still running');
    expect(byId.get('u')?.qualifies).toBe(false);
    expect(byId.get('u')?.reasons).toContain('No completion date recorded');
    expect(byId.get('o')).toMatchObject({ qualifies: true, similar: false });
    expect(result.best[0].project.id).toBe('g');
  });

  it('keeps running projects eligible when the RFP sets no recency window', () => {
    const c = buildProjectCriteria({
      clause: { kind: 'similar_projects', requirement: 'LMS assignments', citation: null }
    });
    const running = project({ id: 'r', title: 'LMS running', end_date: '2027-06-30' }); // explicit-now: compared with TODAY only
    expect(rankProjects([running], c, TODAY).best[0].qualifies).toBe(true);
  });

  it('reads ICT as no province, and IDA as the World Bank only as a standalone capital word (V1-4)', () => {
    expect(buildProjectCriteria({ tenderTitle: 'ICT infrastructure upgrade' }).province).toBeNull();
    expect(buildProjectCriteria({ tenderTitle: 'Works in Islamabad' }).province).toBe('Islamabad');
    expect(buildProjectCriteria({ tenderTitle: 'IDA funded school programme' }).funder).toBe('World Bank');
    expect(buildProjectCriteria({ tenderTitle: 'Training by Ida Hassan and Aida Ltd' }).funder).toBeNull();
  });
});
