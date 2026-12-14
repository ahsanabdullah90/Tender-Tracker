import type { CompanyProfile, KnowledgeBaseItem, KnowledgeCard, VaultDocumentKind } from '../../shared/types.js';
import type { VaultPillarReport, VaultReadinessReport } from '../../shared/vaultOnboardingTypes.js';

/** Classifies a local or OneDrive filename into the best-matching `VaultDocumentKind`. */
export function inferVaultDocKindFromFilename(filename: string): VaultDocumentKind {
  const lower = filename.toLowerCase();
  if (/(^|[^a-z])(cv|resume|biodata|bio-data)([^a-z]|$)/.test(lower)) return 'cv';
  if (/(completion|work[\s_-]*order|experience|award|contract|po\b|reference)/.test(lower)) {
    return 'work_order_or_certificate';
  }
  if (/(pec|ntn|strn|secp|pra|srb|kpra|bra|pseb|tax|registration|certificate|license|licence)/.test(lower)) {
    return 'statutory_certificate';
  }
  if (/(letterhead|logo)/.test(lower)) return 'letterhead';
  if (/(profile|brochure|audited|financial|balance[\s_-]*sheet|turnover)/.test(lower)) return 'company_profile';
  if (/(proposal|methodology|technical|rfp)/.test(lower)) return 'past_proposal';
  return 'other';
}

function isCardExpired(card: KnowledgeCard, nowIso: string): boolean {
  if (!card.valid_until) return false;
  return card.valid_until.slice(0, 10) < nowIso.slice(0, 10);
}

/**
 * Evaluates Firm Vault readiness across the 5 approved Phase 1A pillars:
 * 1. Company profile (name, NTN, address, signatory)
 * 2. Statutory registrations & expiry dates (PEC, PRA/SRB/KPRA, SECP)
 * 3. Audited financials & annual turnover history
 * 4. Past project credentials
 * 5. Key personnel CVs
 */
export function evaluateVaultReadiness(
  companies: readonly CompanyProfile[],
  cards: readonly KnowledgeCard[],
  items: readonly KnowledgeBaseItem[],
  defaultFolder: string,
  now: Date = new Date()
): VaultReadinessReport {
  const nowIso = now.toISOString();
  const pillars: VaultPillarReport[] = [];

  // 1. Company profile
  const primary = companies[0];
  if (!primary) {
    pillars.push({
      id: 'company_profile',
      label: 'Company profile',
      status: 'incomplete',
      detail: 'No company added yet.',
      missingItems: ['Legal name & short name', 'NTN', 'Registered address', 'Authorized signatory']
    });
  } else {
    const missing: string[] = [];
    if (!primary.ntn?.trim()) missing.push('NTN');
    if (!primary.registered_address?.trim()) missing.push('Registered address');
    if (!primary.authorized_signatory_name?.trim()) missing.push('Authorized signatory');
    pillars.push({
      id: 'company_profile',
      label: 'Company profile',
      status: missing.length === 0 ? 'ready' : 'incomplete',
      detail:
        missing.length === 0 ? `${companies.length} company profile(s) complete.` : `Missing: ${missing.join(', ')}`,
      missingItems: missing
    });
  }

  // 2. Statutory registrations & expiry dates
  const statutoryCards = cards.filter(c => c.card_type === 'statutory_proof');
  const verifiedStatutory = statutoryCards.filter(c => c.verified === 1);
  const expiredStatutory = verifiedStatutory.filter(c => isCardExpired(c, nowIso));
  const hasCompanyRegs = companies.some(
    c => Boolean(c.pec_pseb_regs?.trim()) || Boolean(c.sales_tax_regs?.trim()) || Boolean(c.secp_no?.trim())
  );
  if (expiredStatutory.length > 0) {
    pillars.push({
      id: 'statutory_registrations',
      label: 'Statutory registrations & expiry dates',
      status: 'expired',
      detail: `${expiredStatutory.length} verified certificate(s) expired.`,
      missingItems: expiredStatutory.map(c => `Renew ${c.title}`)
    });
  } else if (verifiedStatutory.length > 0 || hasCompanyRegs) {
    const missing: string[] = [];
    if (!companies.some(c => c.pec_pseb_regs?.trim())) missing.push('PEC / PSEB');
    if (!companies.some(c => c.sales_tax_regs?.trim())) missing.push('Provincial tax (PRA/SRB/KPRA)');
    pillars.push({
      id: 'statutory_registrations',
      label: 'Statutory registrations & expiry dates',
      status: verifiedStatutory.length > 0 ? 'ready' : 'incomplete',
      detail:
        verifiedStatutory.length > 0
          ? `${verifiedStatutory.length} verified certificate card(s).`
          : 'Registrations entered on company; upload & verify certificate cards for expiry tracking.',
      missingItems: missing
    });
  } else {
    pillars.push({
      id: 'statutory_registrations',
      label: 'Statutory registrations & expiry dates',
      status: 'incomplete',
      detail: 'No PEC, SECP, or provincial tax registrations verified yet.',
      missingItems: ['PEC / PSEB certificate', 'PRA / SRB / KPRA / GST', 'SECP incorporation']
    });
  }

  // 3. Audited financials & annual turnover
  const hasTurnover = companies.some(c => Boolean(c.annual_turnover_pkr?.trim()));
  const hasFinancialDoc = items.some(i =>
    /(audit|financial|balance[\s_-]*sheet|turnover|tax[\s_-]*return)/i.test(`${i.title} ${i.filename}`)
  );
  if (hasTurnover && hasFinancialDoc) {
    pillars.push({
      id: 'audited_financials',
      label: 'Audited financials & annual turnover',
      status: 'ready',
      detail: 'Turnover recorded and financial statement(s) uploaded.',
      missingItems: []
    });
  } else {
    const missing: string[] = [];
    if (!hasTurnover) missing.push('Annual turnover (PKR)');
    if (!hasFinancialDoc) missing.push('Audited financial statement PDF');
    pillars.push({
      id: 'audited_financials',
      label: 'Audited financials & annual turnover',
      status: 'incomplete',
      detail: hasTurnover
        ? 'Turnover set; upload audited financial statements for RFP verification.'
        : 'Add annual turnover and upload audited financial statements.',
      missingItems: missing
    });
  }

  // 4. Past project credentials
  const verifiedProjects = cards.filter(c => c.card_type === 'project_credential' && c.verified === 1);
  const unverifiedProjects = cards.filter(c => c.card_type === 'project_credential' && c.verified === 0);
  pillars.push({
    id: 'past_projects',
    label: 'Past project credentials',
    status: verifiedProjects.length > 0 ? 'ready' : 'incomplete',
    detail:
      verifiedProjects.length > 0
        ? `${verifiedProjects.length} verified project credential(s).`
        : unverifiedProjects.length > 0
          ? `${unverifiedProjects.length} project card(s) waiting verification.`
          : 'Upload work orders or completion certificates.',
    missingItems: verifiedProjects.length > 0 ? [] : ['Verified project completion certificate / work order']
  });

  // 5. Key personnel CVs
  const verifiedCvs = cards.filter(c => c.card_type === 'personnel_cv' && c.verified === 1);
  const unverifiedCvs = cards.filter(c => c.card_type === 'personnel_cv' && c.verified === 0);
  pillars.push({
    id: 'key_personnel',
    label: 'Key personnel CVs',
    status: verifiedCvs.length > 0 ? 'ready' : 'incomplete',
    detail:
      verifiedCvs.length > 0
        ? `${verifiedCvs.length} verified team CV card(s).`
        : unverifiedCvs.length > 0
          ? `${unverifiedCvs.length} CV card(s) waiting verification.`
          : 'Upload key staff CVs (PM, Team Lead, Subject Experts).',
    missingItems: verifiedCvs.length > 0 ? [] : ['Verified key personnel CV']
  });

  const readyCount = pillars.filter(p => p.status === 'ready').length;
  return {
    scorePct: Math.round((readyCount / 5) * 100),
    readyCount,
    totalPillars: 5,
    defaultFolder,
    pillars
  };
}
