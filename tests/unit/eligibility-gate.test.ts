import { describe, expect, it } from 'vitest';
import { evaluateEligibility } from '../../src/server/domain/eligibilityGate.js';
import {
  normalizeRfpRules,
  parseAmountPkr,
  pecCategoryRank,
  selectEligibilityText
} from '../../src/server/domain/eligibilityParsing.js';
import type { RfpEligibilityRules } from '../../src/shared/eligibility.js';
import type { CompanyProfile, KnowledgeCard } from '../../src/shared/types.js';

const NOW = new Date('2026-12-16T00:00:00Z');

function company(id: string, over: Partial<CompanyProfile> = {}): CompanyProfile {
  return {
    id,
    legal_name: `${id} Pvt Ltd`,
    short_name: id,
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
    ...over
  };
}

function card(
  over: Partial<KnowledgeCard> & Pick<KnowledgeCard, 'id' | 'company_id' | 'card_type' | 'title'>
): KnowledgeCard {
  return { verified: 1, fields: {}, created_at: '2026-01-01', updated_at: '2026-01-01', ...over };
}

const NO_JV = { allowed: null, maxPartners: null, leadSharePct: null, citation: null };

describe('eligibility parsing', () => {
  it('reads PKR amounts in several styles', () => {
    expect(parseAmountPkr('PKR 200 million')).toBe(200_000_000);
    expect(parseAmountPkr('Rs. 45M')).toBe(45_000_000);
    expect(parseAmountPkr('2 crore')).toBe(20_000_000);
    expect(parseAmountPkr('150,000,000')).toBe(150_000_000);
    expect(parseAmountPkr('1.5 billion')).toBe(1_500_000_000);
    expect(parseAmountPkr('none')).toBeNull();
  });

  it('ranks PEC categories, lower is better', () => {
    expect(pecCategoryRank('PEC C-4 (Civil)')).toBe(4);
    expect(pecCategoryRank('Category C-A')).toBe(0);
    expect(pecCategoryRank('C2 or C-3')).toBe(2);
    expect(pecCategoryRank('no category')).toBeNull();
  });

  it('keeps the eligibility pages of a page-tagged corpus in order', () => {
    const corpus = [
      '[Rfp.pdf p.1]\nGeneral introduction of the project.',
      '[Rfp.pdf p.2]\nThe bidder must have an average annual turnover of PKR 200 million and PEC registration.',
      '[Rfp.pdf p.3]\nBid security and joint venture rules apply.'
    ].join('\n\n');
    const out = selectEligibilityText(corpus, 40_000);
    expect(out).not.toContain('p.1]');
    expect(out.indexOf('p.2]')).toBeLessThan(out.indexOf('p.3]'));
  });

  it('cleans the AI answer into rules and drops junk', () => {
    const rules = normalizeRfpRules({
      clauses: [
        { kind: 'turnover', requirement: 'Turnover', amount_pkr: '200 million', citation: '[R.pdf p.4]' },
        { kind: 'weird', requirement: 'Something else' },
        { kind: 'registration' },
        'junk'
      ],
      jv: { allowed: false, max_partners: '2' }
    });
    expect(rules?.clauses.map(c => [c.kind, c.amountPkr])).toEqual([
      ['turnover', 200_000_000],
      ['other', null]
    ]);
    expect(rules?.jv).toMatchObject({ allowed: false, maxPartners: 2 });
    expect(normalizeRfpRules('x')).toBeNull();
  });
});

describe('evaluateEligibility', () => {
  const rules: RfpEligibilityRules = {
    clauses: [
      { kind: 'registration', requirement: 'Registered with NTN', value: 'NTN', citation: '[R.pdf p.3]' },
      { kind: 'pec_category', requirement: 'PEC category C-2 or higher', value: 'C-2', citation: '[R.pdf p.18]' },
      { kind: 'turnover', requirement: 'Average turnover PKR 200M', amountPkr: 200_000_000, citation: '[R.pdf p.5]' },
      { kind: 'bid_security', requirement: 'Bid security 2%', citation: null }
    ],
    jv: NO_JV
  };

  it('is eligible solo when one firm meets every checkable clause', () => {
    const report = evaluateEligibility({
      rules,
      companies: [company('Acme', { ntn: '1234567-8', pec_pseb_regs: 'PEC C-2', annual_turnover_pkr: '250 million' })],
      cards: [],
      model: 'test',
      now: NOW
    });
    expect(report.verdict).toBe('eligible_solo');
    expect(report.lead).toBe('Acme');
    expect(report.clauses.find(c => c.kind === 'bid_security')?.status).toBe('check');
  });

  it('reports a knockout gap with the page and what the Vault holds', () => {
    const report = evaluateEligibility({
      rules,
      companies: [company('Acme', { ntn: '1', pec_pseb_regs: 'PEC C-4', annual_turnover_pkr: '250 million' })],
      cards: [],
      model: 'test',
      now: NOW
    });
    expect(report.verdict).toBe('knockout_gap');
    expect(report.summary).toContain('Needs PEC C-2; Vault holds C-4');
    expect(report.summary).toContain('RFP p. 18');
  });

  it('pairs a lead with a JV partner whose records fill the gap', () => {
    const report = evaluateEligibility({
      rules,
      companies: [
        company('Acme', { ntn: '1', pec_pseb_regs: 'PEC C-4', annual_turnover_pkr: '250 million' }),
        company('Beta', { ntn: '2', pec_pseb_regs: 'PEC C-1', annual_turnover_pkr: '50 million' })
      ],
      cards: [],
      model: 'test',
      now: NOW
    });
    expect(report.verdict).toBe('eligible_jv');
    expect(report.partner).not.toBeNull();
    expect(report.clauses.some(c => c.status === 'met_with_jv')).toBe(true);
  });

  it('does not pair when the RFP bars joint ventures', () => {
    const report = evaluateEligibility({
      rules: { ...rules, jv: { allowed: false, maxPartners: null, leadSharePct: null, citation: '[R.pdf p.9]' } },
      companies: [
        company('Acme', { ntn: '1', pec_pseb_regs: 'PEC C-4', annual_turnover_pkr: '250 million' }),
        company('Beta', { ntn: '2', pec_pseb_regs: 'PEC C-1', annual_turnover_pkr: '50 million' })
      ],
      cards: [],
      model: 'test',
      now: NOW
    });
    expect(report.verdict).toBe('knockout_gap');
    expect(report.summary).toContain('JV is not allowed');
  });

  it('ignores expired statutory cards and unverified cards', () => {
    const sales: RfpEligibilityRules = {
      clauses: [{ kind: 'registration', requirement: 'PRA registration', value: 'PRA', citation: null }],
      jv: NO_JV
    };
    const expired = card({
      id: 'k1',
      company_id: 'Acme',
      card_type: 'statutory_proof',
      title: 'PRA registration certificate',
      valid_until: '2026-06-30'
    });
    const valid = { ...expired, id: 'k2', valid_until: '2027-06-30' }; // explicit-now: NOW is fixed at 2026-12-16
    const unverified = { ...valid, id: 'k3', verified: 0 };
    const run = (cards: KnowledgeCard[]) =>
      evaluateEligibility({ rules: sales, companies: [company('Acme')], cards, model: 'test', now: NOW });
    expect(run([expired]).verdict).toBe('knockout_gap');
    expect(run([expired]).summary).toContain('expired');
    expect(run([unverified]).verdict).toBe('knockout_gap');
    expect(run([valid]).verdict).toBe('eligible_solo');
  });

  it('counts verified similar projects against the count and value floor', () => {
    const exp: RfpEligibilityRules = {
      clauses: [
        {
          kind: 'similar_projects',
          requirement: '3 similar projects of PKR 50M',
          count: 3,
          minProjectValuePkr: 50_000_000,
          citation: null
        }
      ],
      jv: NO_JV
    };
    const mk = (n: number, value: string) =>
      card({
        id: `p${n}`,
        company_id: 'Acme',
        card_type: 'project_credential',
        title: `Project ${n}`,
        fields: { value_pkr: value }
      });
    const run = (cards: KnowledgeCard[]) =>
      evaluateEligibility({ rules: exp, companies: [company('Acme')], cards, model: 'test', now: NOW });
    expect(run([mk(1, '60M'), mk(2, '70M'), mk(3, '10M')]).verdict).toBe('knockout_gap');
    expect(run([mk(1, '60M'), mk(2, '70M'), mk(3, '90M')]).verdict).toBe('eligible_solo');
  });

  it('is unclear without a company or without checkable clauses', () => {
    expect(evaluateEligibility({ rules, companies: [], cards: [], model: 'test', now: NOW }).verdict).toBe('unclear');
    expect(
      evaluateEligibility({
        rules: { clauses: [{ kind: 'bid_security', requirement: 'x', citation: null }], jv: NO_JV },
        companies: [company('Acme')],
        cards: [],
        model: 'test',
        now: NOW
      }).verdict
    ).toBe('unclear');
  });

  it('never qualifies a jv_partner solo and never pairs two jv_partners without an own company', () => {
    const jvA = company('JV_Alpha', {
      firm_role: 'jv_partner',
      ntn: '111',
      pec_pseb_regs: 'PEC C-1',
      annual_turnover_pkr: '300 million'
    });
    const jvB = company('JV_Beta', {
      firm_role: 'jv_partner',
      ntn: '222',
      pec_pseb_regs: 'PEC C-2',
      annual_turnover_pkr: '200 million'
    });
    const report = evaluateEligibility({ rules, companies: [jvA, jvB], cards: [], model: 'test', now: NOW });
    expect(report.verdict).toBe('knockout_gap');
    expect(report.lead).toBeNull();
    expect(report.summary).toContain('JV partners cannot qualify solo');
  });

  it('prefers own_primary over own_sister and pairs own_primary with jv_partner', () => {
    const sister = company('SisterCo', {
      firm_role: 'own_sister',
      ntn: '111',
      pec_pseb_regs: 'PEC C-2',
      annual_turnover_pkr: '250 million'
    });
    const primary = company('PrimaryCo', {
      firm_role: 'own_primary',
      ntn: '222',
      pec_pseb_regs: 'PEC C-2',
      annual_turnover_pkr: '250 million'
    });
    const soloReport = evaluateEligibility({ rules, companies: [sister, primary], cards: [], model: 'test', now: NOW });
    expect(soloReport.verdict).toBe('eligible_solo');
    expect(soloReport.lead).toBe('PrimaryCo');

    const weakPrimary = company('PrimaryCo', { firm_role: 'own_primary', ntn: '222', annual_turnover_pkr: '100M' });
    const jv = company('JVCo', { firm_role: 'jv_partner', pec_pseb_regs: 'PEC C-2', annual_turnover_pkr: '150M' });
    const jvReport = evaluateEligibility({ rules, companies: [weakPrimary, jv], cards: [], model: 'test', now: NOW });
    expect(jvReport.verdict).toBe('eligible_jv');
    expect(jvReport.lead).toBe('PrimaryCo');
    expect(jvReport.partner).toBe('JVCo');
  });

  it('evaluates structured registrations and ignores expired validUntil entries', () => {
    const comp = company('StructCo', {
      firm_role: 'own_primary',
      annual_turnover_pkr: '250 million',
      registrations: [
        { id: 'r1', authorityKey: 'ntn', authorityLabel: 'NTN (FBR)', regNo: '1234567-8' },
        {
          id: 'r2',
          authorityKey: 'pec',
          authorityLabel: 'PEC',
          regNo: '999',
          pecCategory: 'C-2',
          pecCodes: 'CE10',
          validUntil: '2026-01-01' // expired before NOW (2026-12-16)
        }
      ]
    });
    const expiredReport = evaluateEligibility({ rules, companies: [comp], cards: [], model: 'test', now: NOW });
    expect(expiredReport.verdict).toBe('knockout_gap');

    const activeComp = company('StructCo', {
      ...comp,
      registrations: [comp.registrations![0], { ...comp.registrations![1], validUntil: '2027-06-30' }] // explicit-now
    });
    const activeReport = evaluateEligibility({ rules, companies: [activeComp], cards: [], model: 'test', now: NOW });
    expect(activeReport.verdict).toBe('eligible_solo');
  });
});
