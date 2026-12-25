import { describe, expect, it } from 'vitest';
import { buildPrescribedFormTables } from '../../src/server/services/proposal/proposalFormTables.js';
import type { FirmFact } from '../../src/shared/factTypes.js';
import type { CompanyProfile, KnowledgeCard, RfpPrescribedForm } from '../../src/shared/types.js';

const company = (id: string, extra: Partial<CompanyProfile> = {}) =>
  ({ id, legal_name: `Firm ${id}`, short_name: id, ...extra }) as CompanyProfile;

const fact = (extra: Partial<FirmFact>): FirmFact => ({
  id: 'f',
  company_id: 'lead',
  fact_key: 'professional_staff',
  label: 'Professional staff',
  value_number: 12,
  value_text: null,
  unit: 'staff',
  period_year: 2025,
  period_start: null,
  completion: 'not_applicable',
  proof_item_id: 'proof-1',
  proof_page: '3',
  proof_title: 'Audit letter',
  confirmed_at: '',
  created_at: '',
  updated_at: '',
  ...extra
});

const form = (code: string) => ({ id: code, form_code: code, title: code, status: 'include' }) as RfpPrescribedForm;

/** Row label -> the lead bidder's cell of the firm-profile table. */
function profile(facts: FirmFact[], lead = company('lead')): Map<string, string> {
  const [table] = buildPrescribedFormTables({
    packType: 'pack3_technical',
    forms: [form('TECH-1')],
    members: [{ company: lead, role: 'lead' }],
    cards: [],
    facts
  });
  return new Map(table.rows.map(row => [row[0], row[1]]));
}

describe('Form cells state the register facts (EX-1c, L18)', () => {
  it('states each proven figure with its latest year', () => {
    const cells = profile([
      fact({
        fact_key: 'legal_form',
        value_number: null,
        value_text: 'Private limited company',
        unit: 'none',
        period_year: null
      }),
      fact({
        fact_key: 'registration_date',
        value_number: null,
        value_text: '2014-03-09',
        unit: 'none',
        period_year: null
      }),
      fact({ value_number: 9, period_year: 2023 }),
      fact({ value_number: 12, period_year: 2025 })
    ]);
    expect(cells.get('Legal form')).toBe('Private limited company');
    expect(cells.get('Registration date')).toBe('2014-03-09');
    expect(cells.get('Professional staff')).toBe('12 staff (year 2025)');
    expect(cells.get('Years in business')).toBe('[ACTION REQUIRED: years in business]');
  });

  it('claims nothing without proof on file, and says when a newer figure lacks it', () => {
    expect(profile([fact({ proof_item_id: null })]).get('Professional staff')).toBe(
      '[ACTION REQUIRED: attach proof of professional staff]'
    );
    const cells = profile([
      fact({ value_number: 9, period_year: 2023 }),
      fact({ value_number: 12, period_year: 2025, proof_item_id: null })
    ]);
    expect(cells.get('Professional staff')).toBe(
      '9 staff (year 2023) [ACTION REQUIRED: attach proof of the 2025 figure]'
    );
  });

  it('shows completed and ongoing work apart, and only when a bid-team firm has recorded it', () => {
    const students = { fact_key: 'students_assessed', unit: 'students' } as const;
    expect(profile([]).has('Students assessed')).toBe(false);
    expect(
      profile([fact({ ...students, company_id: 'outsider', completion: 'completed' })]).has('Students assessed')
    ).toBe(false);
    const cells = profile([
      fact({ ...students, value_number: 12000, completion: 'completed' }),
      fact({ ...students, value_number: 3000, completion: 'ongoing' })
    ]);
    expect(cells.get('Students assessed')).toBe(
      '12,000 students (year 2025, completed); 3,000 students (year 2025, ongoing)'
    );
  });

  it("never states another firm's figure as the member's", () => {
    expect(profile([fact({ company_id: 'outsider' })]).get('Professional staff')).toBe(
      '[ACTION REQUIRED: professional staff]'
    );
  });

  it('flags a cell that points elsewhere, but not words in a description', () => {
    const cells = profile([], company('lead', { annual_turnover_pkr: 'As stated in the audited statements' }));
    expect(cells.get('Annual turnover (PKR)')).toBe(
      'As stated in the audited statements [ACTION REQUIRED: state the fact itself, not where to find it]'
    );
    const card = {
      id: 'c',
      company_id: 'lead',
      card_type: 'project_credential',
      title: 'Testing of staff attached to schools',
      verified: 1,
      fields: { client: 'Education department', reference_no: 'See annex B', summary: 'Staff attached to schools' },
      created_at: '',
      updated_at: ''
    } as KnowledgeCard;
    const [table] = buildPrescribedFormTables({
      packType: 'pack3_technical',
      forms: [form('TECH-2')],
      members: [{ company: company('lead'), role: 'lead' }],
      cards: [card]
    });
    const row = table.rows[0];
    expect(row[1]).toBe('Testing of staff attached to schools');
    expect(row[4]).toContain('[ACTION REQUIRED: state the fact itself');
    expect(row[6]).toBe('Staff attached to schools');
  });
});
