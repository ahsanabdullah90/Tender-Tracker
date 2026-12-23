import { describe, expect, it } from 'vitest';
import {
  buildPrescribedFormTables,
  ACTION_REQUIRED_RX
} from '../../src/server/services/proposal/proposalFormTables.js';
import type { TeamCvRow } from '../../src/shared/personnelTypes.js';
import type { CompanyProfile, KnowledgeCard, RfpPrescribedForm } from '../../src/shared/types.js';

const form = {
  id: 'f1',
  tender_id: 't1',
  form_code: 'TECH-6',
  title: 'Curriculum Vitae of Key Staff',
  status: 'include'
} as RfpPrescribedForm;

const company = { id: 'c1', legal_name: 'DNK Education Services', short_name: 'DNK' } as CompanyProfile;

const cvCard = {
  id: 'k1',
  company_id: 'c1',
  card_type: 'personnel_cv',
  title: 'Card Person',
  verified: 1,
  valid_until: null,
  fields: { full_name: 'Card Person', proposed_role: 'Expert' },
  created_at: '',
  updated_at: ''
} as unknown as KnowledgeCard;

const table = (teamCvRows?: TeamCvRow[]) =>
  buildPrescribedFormTables({
    packType: 'pack3_technical',
    forms: [form],
    members: [{ company, role: 'lead' }],
    cards: [cvCard],
    ...(teamCvRows ? { teamCvRows } : {})
  }).find(t => t.template === 'team_cvs')!;

describe('TECH-5/6 team table from confirmed people (V2)', () => {
  it('fills one row per key position from the matched confirmed person', () => {
    const t = table([
      {
        position: 'Team Leader',
        full_name: 'Ayesha Khan',
        qualification: 'MSc Hydrology',
        experience: '16 years',
        company_id: 'c1',
        company_name: 'DNK',
        flags: []
      }
    ]);
    expect(t.rows).toEqual([['1', 'Ayesha Khan', 'Team Leader', 'MSc Hydrology', '16 years', 'DNK (Lead Bidder)']]);
  });

  it('shows an explicit action-required cell for a position nobody fits', () => {
    const t = table([
      {
        position: 'Hydrologist',
        full_name: '',
        qualification: '',
        experience: '',
        company_id: '',
        company_name: '',
        flags: ['gap']
      }
    ]);
    expect(t.rows[0][1]).toBe('[ACTION REQUIRED: person for Hydrologist]');
    expect(t.rows[0][2]).toBe('Hydrologist');
    expect(ACTION_REQUIRED_RX.test(t.rows[0][1])).toBe(true);
    expect(t.rows[0][3]).toBe('');
  });

  it('flags a matched person whose qualification or experience is blank', () => {
    const t = table([
      {
        position: 'Expert',
        full_name: 'Omar',
        qualification: '',
        experience: '',
        company_id: 'c1',
        company_name: 'DNK',
        flags: []
      }
    ]);
    expect(t.rows[0][3]).toBe('[ACTION REQUIRED: highest qualification]');
    expect(t.rows[0][4]).toBe('[ACTION REQUIRED: experience]');
  });

  it('shows the shortfall of a person who does not fully meet the position (V2-1)', () => {
    const t = table([
      {
        position: 'Hydrologist',
        full_name: 'Omar',
        qualification: 'MSc',
        experience: '8 years',
        company_id: 'c1',
        company_name: 'DNK',
        flags: ['8 years, needs 10']
      }
    ]);
    expect(t.rows[0][1]).toBe('Omar');
    expect(t.rows[0][4]).toBe('8 years [CHECK: 8 years, needs 10]');
  });

  it('prints the firm name, never a raw id, when the firm is not on the bid team', () => {
    const t = buildPrescribedFormTables({
      packType: 'pack3_technical',
      forms: [form],
      members: [],
      cards: [],
      teamCvRows: [
        {
          position: 'Expert',
          full_name: 'Sana',
          qualification: 'BSc',
          experience: '12 years',
          company_id: 'comp_abc123',
          company_name: 'DNK Education',
          flags: []
        }
      ]
    }).find(x => x.template === 'team_cvs')!;
    expect(t.rows[0][5]).toBe('DNK Education');
    expect(t.rows[0].join(' ')).not.toContain('comp_abc123');
  });

  it('keeps using verified CV cards when no key positions are saved', () => {
    expect(table().rows[0][1]).toBe('Card Person');
    expect(table([]).rows[0][1]).toBe('Card Person');
  });
});
