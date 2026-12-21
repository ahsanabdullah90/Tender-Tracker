import type {
  BidTeamMember,
  CachedDossier,
  CompanyProfile,
  FirmRole,
  StudioPreflightCheck,
  StudioPreflightExpiredRegistration,
  StudioPreflightSummary
} from '../../shared/types.js';

export interface StudioPreflightInput {
  bidTeam: readonly BidTeamMember[];
  companies: readonly CompanyProfile[];
  verifiedCardsCount: number;
  indexedDocsCount: number;
  now?: Date;
}

/** Counts cached client/RFP documents (excludes non-client portal notices). */
export function countIndexedClientDocs(cachedDossiers: readonly CachedDossier[] | null | undefined): number {
  if (!Array.isArray(cachedDossiers)) return 0;
  return cachedDossiers.filter(d => d.clientDocument !== false).length;
}

/** Returns expired statutory registrations for the given companies against `todayIso` (`YYYY-MM-DD`). */
export function collectExpiredRegistrations(
  companies: readonly CompanyProfile[],
  todayIso: string
): StudioPreflightExpiredRegistration[] {
  const expired: StudioPreflightExpiredRegistration[] = [];
  for (const company of companies) {
    const regs = company.registrations ?? [];
    for (const reg of regs) {
      const validUntil = reg.validUntil ? String(reg.validUntil).trim().slice(0, 10) : '';
      if (!validUntil || validUntil >= todayIso) continue;
      expired.push({
        companyShortName: company.short_name || company.legal_name,
        authorityLabel: reg.authorityLabel || reg.authorityKey,
        expiryDate: validUntil
      });
    }
  }
  return expired;
}

function roleOf(company: CompanyProfile): FirmRole {
  return company.firm_role ?? 'own_primary';
}

/**
 * Evaluates a non-blocking Proposal Studio pre-flight summary (G-11).
 * Warns when setup is incomplete or registrations are expired, never blocks drafting.
 * Strictly avoids guessing companies[0] when no primary company is assigned (G-13).
 */
export function evaluateStudioPreflight(input: StudioPreflightInput): StudioPreflightSummary {
  const { bidTeam, companies, verifiedCardsCount, indexedDocsCount } = input;
  const todayIso = (input.now ?? new Date()).toISOString().slice(0, 10);
  const companyById = new Map(companies.map(c => [c.id, c]));
  const hasPrimaryCompany = companies.some(c => c.firm_role === 'own_primary');

  const leadMember = bidTeam.find(m => m.role === 'lead') ?? null;
  const leadProfile = leadMember ? (companyById.get(leadMember.company_id) ?? null) : null;
  const leadRole = leadProfile ? roleOf(leadProfile) : null;

  const seenJvIds = new Set<string>();
  const jvProfiles: CompanyProfile[] = [];
  for (const member of bidTeam) {
    if (member.role !== 'jv_partner') continue;
    if (leadProfile && member.company_id === leadProfile.id) continue;
    if (seenJvIds.has(member.company_id)) continue;
    const comp = companyById.get(member.company_id);
    if (!comp) continue;
    seenJvIds.add(comp.id);
    jvProfiles.push(comp);
  }

  const teamProfiles: CompanyProfile[] = [...(leadProfile ? [leadProfile] : []), ...jvProfiles];
  const expiredRegistrations = collectExpiredRegistrations(teamProfiles, todayIso);

  const checks: StudioPreflightCheck[] = [];

  // 1. Lead bidder
  if (!leadProfile && !hasPrimaryCompany) {
    checks.push({
      key: 'lead_bidder',
      status: 'warn',
      label: 'Lead bidder',
      detail: 'Choose your primary company in Firm Vault (no Lead Bidder assigned).'
    });
  } else if (!leadProfile) {
    checks.push({
      key: 'lead_bidder',
      status: 'warn',
      label: 'Lead bidder',
      detail: 'No Lead Bidder selected for this opportunity.'
    });
  } else if (leadRole === 'jv_partner') {
    checks.push({
      key: 'lead_bidder',
      status: 'warn',
      label: 'Lead bidder',
      detail: `${leadProfile.short_name} is a JV partner and cannot be selected as the solo Lead Bidder.`
    });
  } else {
    checks.push({
      key: 'lead_bidder',
      status: 'ok',
      label: 'Lead bidder',
      detail: leadProfile.short_name
    });
  }

  // 2. JV partners
  if (jvProfiles.length === 0) {
    checks.push({
      key: 'jv_partners',
      status: 'info',
      label: 'JV partners',
      detail: 'Solo bid (no JV partners selected).'
    });
  } else if (!leadProfile || leadRole === 'jv_partner') {
    checks.push({
      key: 'jv_partners',
      status: 'warn',
      label: 'JV partners',
      detail: `${jvProfiles.length} JV partner(s) selected without an eligible Lead Bidder.`
    });
  } else {
    checks.push({
      key: 'jv_partners',
      status: 'ok',
      label: 'JV partners',
      detail: jvProfiles.map(p => p.short_name).join(', ')
    });
  }

  // 3. Verified Vault cards
  if (verifiedCardsCount <= 0) {
    checks.push({
      key: 'vault_cards',
      status: 'warn',
      label: 'Vault cards',
      detail:
        teamProfiles.length === 0
          ? 'Assign a bid team to pull verified Vault cards.'
          : 'No verified Vault cards found for this bid team.'
    });
  } else {
    checks.push({
      key: 'vault_cards',
      status: 'ok',
      label: 'Vault cards',
      detail: `${verifiedCardsCount} verified card${verifiedCardsCount === 1 ? '' : 's'}`
    });
  }

  // 4. Indexed client/RFP documents
  if (indexedDocsCount <= 0) {
    checks.push({
      key: 'rfp_docs',
      status: 'warn',
      label: 'RFP docs',
      detail: 'No indexed client/RFP documents yet.'
    });
  } else {
    checks.push({
      key: 'rfp_docs',
      status: 'ok',
      label: 'RFP docs',
      detail: `${indexedDocsCount} indexed doc${indexedDocsCount === 1 ? '' : 's'}`
    });
  }

  // 5. Statutory registrations
  if (expiredRegistrations.length > 0) {
    const names = expiredRegistrations.map(r => `${r.companyShortName}: ${r.authorityLabel}`).join(', ');
    checks.push({
      key: 'registrations',
      status: 'warn',
      label: 'Registrations',
      detail: `${expiredRegistrations.length} expired (${names})`
    });
  } else if (teamProfiles.length === 0) {
    checks.push({
      key: 'registrations',
      status: 'info',
      label: 'Registrations',
      detail: 'Select a Lead Bidder to check registration expiry dates.'
    });
  } else {
    checks.push({
      key: 'registrations',
      status: 'ok',
      label: 'Registrations',
      detail: 'All recorded registrations are current.'
    });
  }

  return {
    ready: checks.every(c => c.status !== 'warn'),
    hasPrimaryCompany,
    leadCompany: leadProfile
      ? {
          id: leadProfile.id,
          shortName: leadProfile.short_name,
          legalName: leadProfile.legal_name,
          role: roleOf(leadProfile)
        }
      : null,
    jvPartners: jvProfiles.map(p => ({
      id: p.id,
      shortName: p.short_name,
      legalName: p.legal_name
    })),
    verifiedCardsCount,
    indexedDocsCount,
    expiredRegistrations,
    checks
  };
}
