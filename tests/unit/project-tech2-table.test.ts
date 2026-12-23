import { describe, expect, it } from 'vitest';
import { buildPrescribedFormTables } from '../../src/server/services/proposal/proposalFormTables.js';
import { similarExperienceRowsFromProjects } from '../../src/server/services/proposal/similarExperienceTable.js';
import type { FirmProject, RankedProject } from '../../src/shared/firmProjects.js';
import type { CompanyProfile, KnowledgeCard, RfpPrescribedForm } from '../../src/shared/types.js';

const company = { id: 'c1', legal_name: 'DNK Education Services', short_name: 'DNK' } as CompanyProfile;
const members = [{ company, role: 'lead' as const }];

function ranked(
  extra: Partial<FirmProject> & { id: string; title: string },
  qualifies = true,
  similar = true
): RankedProject {
  return {
    project: {
      company_id: 'c1',
      role: 'lead',
      confirmed_at: '',
      created_at: '',
      updated_at: '',
      ...extra
    } as FirmProject,
    score: 80,
    qualifies,
    similar,
    reasons: []
  };
}

describe('TECH-2 filled from the projects register (V1)', () => {
  it('lists only qualifying projects of the bid team, best first, with gaps marked', () => {
    const rows = similarExperienceRowsFromProjects(
      [
        ranked({
          id: 'a',
          title: 'LMS rollout',
          client: 'HED KP',
          value_pkr: 45_000_000,
          reference_no: 'WO-1',
          description: 'Built an LMS'
        }),
        ranked({ id: 'b', title: 'Too small', value_pkr: 1_000 }, false),
        ranked({ id: 'e', title: 'Different subject' }, true, false),
        ranked({ id: 'c', title: 'Other firm', company_id: 'zzz' }),
        ranked({ id: 'd', title: 'No facts' })
      ],
      members
    );
    expect(rows).toEqual([
      ['1', 'LMS rollout', 'HED KP', 'PKR 45,000,000', 'WO-1', 'DNK (Lead Bidder)', 'Built an LMS'],
      [
        '2',
        'No facts',
        '[ACTION REQUIRED: client]',
        '[ACTION REQUIRED: contract value]',
        '[ACTION REQUIRED: reference no.]',
        'DNK (Lead Bidder)',
        '[ACTION REQUIRED: description]'
      ]
    ]);
  });

  it('gives null when nothing qualifies, so the verified project cards are used instead', () => {
    expect(similarExperienceRowsFromProjects([ranked({ id: 'a', title: 'x' }, false)], members)).toBeNull();
    expect(similarExperienceRowsFromProjects([ranked({ id: 'a', title: 'x' })], [])).toBeNull();
  });

  const form = {
    id: 'f1',
    tender_id: 't',
    form_code: 'TECH-2',
    title: 'Similar Assignments',
    status: 'include'
  } as unknown as RfpPrescribedForm;
  const card = {
    id: 'k1',
    company_id: 'c1',
    card_type: 'project_credential',
    title: 'Card project',
    verified: 1,
    fields: { client: 'Card client' }
  } as unknown as KnowledgeCard;

  it('uses the register for the TECH-2 table and falls back to cards without it', () => {
    const base = { packType: 'pack3_technical' as const, forms: [form], members, cards: [card] };
    const fromRegister = buildPrescribedFormTables({
      ...base,
      projects: [ranked({ id: 'a', title: 'Register project' })]
    });
    expect(fromRegister[0].rows[0][1]).toBe('Register project');
    const fromCards = buildPrescribedFormTables(base);
    expect(fromCards[0].rows[0][1]).toBe('Card project');
    const noneQualify = buildPrescribedFormTables({
      ...base,
      projects: [ranked({ id: 'a', title: 'Register project' }, false)]
    });
    expect(noneQualify[0].rows[0][1]).toBe('Card project');
  });
});
