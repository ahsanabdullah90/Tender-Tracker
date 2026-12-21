import { describe, expect, it } from 'vitest';
import {
  collectExpiredRegistrations,
  countIndexedClientDocs,
  evaluateStudioPreflight
} from '../../src/server/domain/studioPreflight.js';
import type { CompanyProfile } from '../../src/shared/types.js';

const NOW = new Date('2026-12-21T06:00:00.000Z');
const isoDay = (offsetDays: number) => new Date(NOW.getTime() + offsetDays * 86_400_000).toISOString().slice(0, 10);

const makeCompany = (
  overrides: Partial<CompanyProfile> & Pick<CompanyProfile, 'id' | 'short_name'>
): CompanyProfile => ({
  legal_name: `${overrides.short_name} Pvt Ltd`,
  firm_role: 'own_primary',
  registrations: [],
  created_at: isoDay(-30),
  updated_at: isoDay(-1),
  ...overrides
});

describe('studioPreflight domain (S-4, G-11, G-13)', () => {
  it('warns "Choose your primary company" when no company has role own_primary and no lead is assigned (G-13)', () => {
    const sister = makeCompany({ id: 'c-sis', short_name: 'Sister Co', firm_role: 'own_sister' });
    const jv = makeCompany({ id: 'c-jv', short_name: 'JV Co', firm_role: 'jv_partner' });

    const result = evaluateStudioPreflight({
      bidTeam: [],
      companies: [sister, jv],
      verifiedCardsCount: 0,
      indexedDocsCount: 0,
      now: NOW
    });

    expect(result.ready).toBe(false);
    expect(result.hasPrimaryCompany).toBe(false);
    expect(result.leadCompany).toBeNull();
    expect(result.jvPartners).toEqual([]);
    const leadCheck = result.checks.find(c => c.key === 'lead_bidder')!;
    expect(leadCheck.status).toBe('warn');
    expect(leadCheck.detail).toContain('Choose your primary company');
    expect(result.checks.find(c => c.key === 'jv_partners')?.status).toBe('info');
    expect(result.checks.find(c => c.key === 'vault_cards')?.status).toBe('warn');
    expect(result.checks.find(c => c.key === 'rfp_docs')?.status).toBe('warn');
    expect(result.checks.find(c => c.key === 'registrations')?.status).toBe('info');
  });

  it('reports ready when lead + JV partner, verified cards, indexed docs and current registrations are present', () => {
    const primary = makeCompany({
      id: 'c-lead',
      short_name: 'Apex Eng',
      firm_role: 'own_primary',
      registrations: [{ id: 'r1', authorityKey: 'pec', authorityLabel: 'PEC', regNo: '1234', validUntil: isoDay(90) }]
    });
    const jv = makeCompany({
      id: 'c-jv',
      short_name: 'Delta Solar',
      firm_role: 'jv_partner',
      registrations: [{ id: 'r2', authorityKey: 'pra', authorityLabel: 'PRA', regNo: '5678', validUntil: isoDay(45) }]
    });

    const result = evaluateStudioPreflight({
      bidTeam: [
        { company_id: 'c-lead', role: 'lead' },
        { company_id: 'c-jv', role: 'jv_partner' },
        { company_id: 'c-jv', role: 'jv_partner' },
        { company_id: 'c-lead', role: 'jv_partner' }
      ],
      companies: [primary, jv],
      verifiedCardsCount: 4,
      indexedDocsCount: 2,
      now: NOW
    });

    expect(result.ready).toBe(true);
    expect(result.hasPrimaryCompany).toBe(true);
    expect(result.leadCompany).toEqual({
      id: 'c-lead',
      shortName: 'Apex Eng',
      legalName: 'Apex Eng Pvt Ltd',
      role: 'own_primary'
    });
    expect(result.jvPartners).toEqual([{ id: 'c-jv', shortName: 'Delta Solar', legalName: 'Delta Solar Pvt Ltd' }]);
    expect(result.expiredRegistrations).toEqual([]);
    expect(result.checks.every(c => c.status === 'ok')).toBe(true);
  });

  it('reports ready for a solo own_primary bid with JV check as info', () => {
    const primary = makeCompany({ id: 'c-lead', short_name: 'Apex Eng', firm_role: 'own_primary' });
    const result = evaluateStudioPreflight({
      bidTeam: [{ company_id: 'c-lead', role: 'lead' }],
      companies: [primary],
      verifiedCardsCount: 1,
      indexedDocsCount: 1,
      now: NOW
    });

    expect(result.ready).toBe(true);
    expect(result.checks.find(c => c.key === 'jv_partners')?.status).toBe('info');
    expect(result.checks.find(c => c.key === 'vault_cards')?.detail).toBe('1 verified card');
    expect(result.checks.find(c => c.key === 'rfp_docs')?.detail).toBe('1 indexed doc');
  });

  it('warns when a jv_partner is assigned as lead bidder or when JV partners lack an eligible lead', () => {
    const primary = makeCompany({ id: 'c-lead', short_name: 'Apex Eng', firm_role: 'own_primary' });
    const jv = makeCompany({ id: 'c-jv', short_name: 'Delta Solar', firm_role: 'jv_partner' });

    const jvAsLead = evaluateStudioPreflight({
      bidTeam: [{ company_id: 'c-jv', role: 'lead' }],
      companies: [primary, jv],
      verifiedCardsCount: 2,
      indexedDocsCount: 1,
      now: NOW
    });
    expect(jvAsLead.ready).toBe(false);
    expect(jvAsLead.checks.find(c => c.key === 'lead_bidder')?.status).toBe('warn');
    expect(jvAsLead.checks.find(c => c.key === 'lead_bidder')?.detail).toContain('JV partner');

    const jvWithoutLead = evaluateStudioPreflight({
      bidTeam: [{ company_id: 'c-jv', role: 'jv_partner' }],
      companies: [primary, jv],
      verifiedCardsCount: 2,
      indexedDocsCount: 1,
      now: NOW
    });
    expect(jvWithoutLead.ready).toBe(false);
    expect(jvWithoutLead.checks.find(c => c.key === 'lead_bidder')?.status).toBe('warn');
    expect(jvWithoutLead.checks.find(c => c.key === 'jv_partners')?.status).toBe('warn');
  });

  it('warns on expired registrations across lead and JV partner companies', () => {
    const primary = makeCompany({
      id: 'c-lead',
      short_name: 'Apex Eng',
      firm_role: 'own_primary',
      registrations: [
        { id: 'r1', authorityKey: 'pec', authorityLabel: 'PEC', regNo: '1234', validUntil: isoDay(-10) },
        { id: 'r2', authorityKey: 'ntn', authorityLabel: 'NTN (FBR)', regNo: '111', validUntil: isoDay(0) }
      ]
    });
    const jv = makeCompany({
      id: 'c-jv',
      short_name: 'Delta Solar',
      firm_role: 'jv_partner',
      registrations: [{ id: 'r3', authorityKey: 'srb', authorityLabel: 'SRB', regNo: '999', validUntil: isoDay(-2) }]
    });

    const expired = collectExpiredRegistrations([primary, jv], isoDay(0));
    expect(expired).toEqual([
      { companyShortName: 'Apex Eng', authorityLabel: 'PEC', expiryDate: isoDay(-10) },
      { companyShortName: 'Delta Solar', authorityLabel: 'SRB', expiryDate: isoDay(-2) }
    ]);

    const result = evaluateStudioPreflight({
      bidTeam: [
        { company_id: 'c-lead', role: 'lead' },
        { company_id: 'c-jv', role: 'jv_partner' }
      ],
      companies: [primary, jv],
      verifiedCardsCount: 2,
      indexedDocsCount: 1,
      now: NOW
    });
    expect(result.ready).toBe(false);
    expect(result.expiredRegistrations).toHaveLength(2);
    const regCheck = result.checks.find(c => c.key === 'registrations')!;
    expect(regCheck.status).toBe('warn');
    expect(regCheck.detail).toContain('Apex Eng: PEC');
    expect(regCheck.detail).toContain('Delta Solar: SRB');
  });

  it('counts only client/RFP dossiers and excludes non-client portal notices', () => {
    expect(countIndexedClientDocs(undefined)).toBe(0);
    expect(
      countIndexedClientDocs([
        { label: 'RFP', localPath: 'a.pdf', originalUrl: 'u1', mimeType: 'application/pdf', sha256: '1' },
        {
          label: 'Portal notice',
          localPath: 'b.html',
          originalUrl: 'u2',
          mimeType: 'text/html',
          sha256: '2',
          clientDocument: false
        },
        {
          label: 'BOQ',
          localPath: 'c.xlsx',
          originalUrl: 'u3',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sha256: '3',
          clientDocument: true
        }
      ])
    ).toBe(2);
  });
});
