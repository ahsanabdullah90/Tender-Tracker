import { describe, expect, it } from 'vitest';
import {
  degreeLevelFromText,
  highestDegreeLevel,
  matchPersonnelToPositions,
  parseYears,
  roleSimilarity,
  scoreCandidate
} from '../../src/server/domain/personnelMatcher.js';
import type { FirmPerson, KeyPosition } from '../../src/shared/personnelTypes.js';

function person(over: Partial<FirmPerson> & { id: string; full_name: string }): FirmPerson {
  return {
    company_id: 'comp-1',
    degrees: [],
    total_years: null,
    languages: [],
    availability: 'available',
    cv_item_id: null,
    source_card_id: null,
    confirmed: 1,
    notes: '',
    roles: [],
    created_at: '2026-12-23',
    updated_at: '2026-12-23',
    ...over
  };
}

function position(over: Partial<KeyPosition> & { id: string; title: string }): KeyPosition {
  return { min_years: null, min_degree: null, field: '', similar_roles: [], ...over };
}

const role = (title: string) => ({
  id: title,
  personnel_id: 'x',
  title,
  organization: '',
  project: '',
  start_date: null,
  end_date: null
});

describe('degree and years reading', () => {
  it('reads the degree level from CV wording', () => {
    expect(degreeLevelFromText('PhD in Hydrology')).toBe('phd');
    // Software names are not degrees (V2-5)
    expect(degreeLevelFromText('MS Office')).toBe('none');
    expect(degreeLevelFromText('Certificate in MS-Excel and MS Project')).toBe('none');
    expect(degreeLevelFromText('MS Civil Engineering')).toBe('masters');
    expect(degreeLevelFromText('M.Sc. Environmental Engineering')).toBe('masters');
    expect(degreeLevelFromText('MBA')).toBe('masters');
    expect(degreeLevelFromText('B.E. Civil Engineering')).toBe('bachelors');
    expect(degreeLevelFromText('BSc (Hons) Agriculture')).toBe('bachelors');
    expect(degreeLevelFromText('Diploma of Associate Engineer (DAE)')).toBe('diploma');
    expect(degreeLevelFromText('Certificate in Excel')).toBe('none');
  });

  it('takes the highest degree a person holds', () => {
    const p = person({
      id: 'p1',
      full_name: 'A',
      degrees: [
        { level: 'bachelors', title: 'BE' },
        { level: 'masters', title: 'MS' }
      ]
    });
    expect(highestDegreeLevel(p)).toBe('masters');
  });

  it('reads years from experience text', () => {
    expect(parseYears('15+ years of experience')).toBe(15);
    expect(parseYears('over 8 yrs')).toBe(8);
    expect(parseYears('seasoned')).toBeNull();
  });
});

describe('role similarity', () => {
  it('treats the same words as exact and overlapping words as similar', () => {
    expect(roleSimilarity('Team Leader', 'Team Lead')).toBe('exact');
    expect(roleSimilarity('Team Leader', 'Project Manager')).toBe('similar');
    expect(roleSimilarity('Procurement Expert', 'Senior Procurement Specialist')).toBe('exact');
    expect(roleSimilarity('Environmental Specialist', 'Accountant')).toBe('none');
  });
});

describe('scoring a person against a position', () => {
  const pos = position({ id: 'pos-1', title: 'Team Leader', min_years: 15, min_degree: 'masters' });

  it('flags every minimum that is not met, in plain words', () => {
    const c = scoreCandidate(
      pos,
      person({ id: 'p1', full_name: 'Ali', total_years: 9, degrees: [{ level: 'bachelors', title: 'BE' }] })
    );
    expect(c.meets_years).toBe(false);
    expect(c.meets_degree).toBe(false);
    expect(c.fully_meets).toBe(false);
    expect(c.flags).toContain('9 years, needs 15');
    expect(c.flags).toContain('Degree is bachelors, needs masters');
    expect(c.flags).toContain('No similar position on record');
  });

  it('reports years as a flag when none are recorded', () => {
    const c = scoreCandidate(pos, person({ id: 'p1', full_name: 'Ali' }));
    expect(c.meets_years).toBe(false);
    expect(c.flags.some(f => f.startsWith('Years of experience not recorded'))).toBe(true);
  });

  it('marks a person who meets everything as fully meeting', () => {
    const c = scoreCandidate(
      pos,
      person({
        id: 'p1',
        full_name: 'Sara',
        total_years: 18,
        degrees: [{ level: 'masters', title: 'MSc' }],
        roles: [role('Team Leader')]
      })
    );
    expect(c.fully_meets).toBe(true);
    expect(c.role_fit).toBe('exact');
  });

  it('does not count a person marked not available', () => {
    const c = scoreCandidate(
      pos,
      person({
        id: 'p1',
        full_name: 'Sara',
        total_years: 18,
        degrees: [{ level: 'masters', title: 'MSc' }],
        roles: [role('Team Leader')],
        availability: 'unavailable'
      })
    );
    expect(c.fully_meets).toBe(false);
    expect(c.flags).toContain('Marked not available');
  });
});

describe('matching people to positions', () => {
  const sara = person({
    id: 'sara',
    full_name: 'Sara',
    total_years: 20,
    degrees: [{ level: 'masters', title: 'MSc' }],
    roles: [role('Team Leader'), role('Procurement Specialist')]
  });
  const omar = person({
    id: 'omar',
    full_name: 'Omar',
    total_years: 12,
    degrees: [{ level: 'bachelors', title: 'BE' }],
    roles: [role('Procurement Expert')]
  });
  const positions = [
    position({ id: 'a', title: 'Team Leader', min_years: 15, min_degree: 'masters' }),
    position({ id: 'b', title: 'Procurement Expert', min_years: 10, min_degree: 'bachelors' })
  ];

  it('uses each person once and assigns the hardest position first', () => {
    const result = matchPersonnelToPositions('t1', positions, [omar, sara]);
    const byId = new Map(result.matches.map(m => [m.position.id, m]));
    expect(byId.get('a')?.assigned?.person_id).toBe('sara');
    expect(byId.get('b')?.assigned?.person_id).toBe('omar');
    expect(result.gap_count).toBe(0);
  });

  it('reports a gap when nobody confirmed fits, and ignores draft records', () => {
    const draft = { ...sara, confirmed: 0 as const };
    const result = matchPersonnelToPositions('t1', positions, [draft, omar]);
    const a = result.matches.find(m => m.position.id === 'a');
    expect(a?.assigned).toBeNull();
    expect(a?.gaps).toContain('Nobody confirmed fits this position');
    expect(result.gap_count).toBe(1);
  });

  it('says so when there are no confirmed people at all', () => {
    const result = matchPersonnelToPositions('t1', positions, []);
    expect(result.matches[0].gaps).toContain('No confirmed people in the Vault yet');
    expect(result.gap_count).toBe(2);
  });

  it('still lists a partly fitting person as assigned, with the shortfall as gaps', () => {
    const young = person({
      id: 'young',
      full_name: 'Young',
      total_years: 8,
      degrees: [{ level: 'masters', title: 'MSc' }],
      roles: [role('Team Lead')]
    });
    const result = matchPersonnelToPositions('t1', [positions[0]], [young]);
    expect(result.matches[0].assigned?.person_id).toBe('young');
    expect(result.matches[0].assigned?.fully_meets).toBe(false);
    expect(result.matches[0].gaps).toContain('8 years, needs 15');
    expect(result.gap_count).toBe(1);
  });
});
