import {
  ENTITY_TYPES,
  FIRM_ROLES,
  type CompanyProfile,
  type CompanyRegistration,
  type EntityType,
  type FirmRole,
  type KnowledgeBaseItem,
  type KnowledgeCard,
  type VaultDocumentKind
} from '../../shared/types.js';
import type { VaultPillarReport, VaultReadinessReport } from '../../shared/vaultOnboardingTypes.js';

export function normalizeFirmRole(value: unknown): FirmRole {
  return typeof value === 'string' && (FIRM_ROLES as readonly string[]).includes(value)
    ? (value as FirmRole)
    : 'own_primary';
}

export function normalizeEntityType(value: unknown): EntityType | null {
  return typeof value === 'string' && (ENTITY_TYPES as readonly string[]).includes(value)
    ? (value as EntityType)
    : null;
}

export function customRegistrationKey(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug ? `custom_${slug}` : 'custom_other';
}

export function hydrateRegistrationsFromLegacy(legacy: {
  ntn?: string | null;
  sales_tax_regs?: string | null;
  secp_no?: string | null;
  pec_pseb_regs?: string | null;
}): CompanyRegistration[] {
  const out: CompanyRegistration[] = [];
  if (legacy.ntn?.trim()) {
    out.push({ id: 'legacy-ntn', authorityKey: 'ntn', authorityLabel: 'NTN (FBR)', regNo: legacy.ntn.trim() });
  }
  if (legacy.sales_tax_regs?.trim()) {
    const parts = legacy.sales_tax_regs
      .split(/[,;]+/)
      .map(s => s.trim())
      .filter(Boolean);
    parts.forEach((part, idx) => {
      const upper = part.toUpperCase();
      let authorityKey = 'fbr_strn';
      let authorityLabel = 'FBR STRN / GST';
      if (/\bKPRA\b/.test(upper)) {
        authorityKey = 'kpra';
        authorityLabel = 'KPRA';
      } else if (/\bPRA\b/.test(upper)) {
        authorityKey = 'pra';
        authorityLabel = 'PRA';
      } else if (/\bSRB\b/.test(upper)) {
        authorityKey = 'srb';
        authorityLabel = 'SRB';
      } else if (/\bBRA\b/.test(upper)) {
        authorityKey = 'bra';
        authorityLabel = 'BRA';
      }
      const cleaned = part.replace(new RegExp(`^${authorityLabel}\\s*[:#-]?\\s*`, 'i'), '').trim();
      out.push({
        id: `legacy-st-${idx}`,
        authorityKey,
        authorityLabel,
        regNo: cleaned || part
      });
    });
  }
  if (legacy.secp_no?.trim()) {
    out.push({
      id: 'legacy-secp',
      authorityKey: 'secp',
      authorityLabel: 'SECP Incorporation',
      regNo: legacy.secp_no.trim()
    });
  }
  if (legacy.pec_pseb_regs?.trim()) {
    const parts = legacy.pec_pseb_regs
      .split(/;|\s*,\s*(?![^(]*\))/)
      .map(s => s.trim())
      .filter(Boolean);
    parts.forEach((part, idx) => {
      if (/\bpseb\b/i.test(part)) {
        const cleaned = part.replace(/^pseb\s*[:#-]?\s*/i, '').trim();
        out.push({ id: `legacy-pec-${idx}`, authorityKey: 'pseb', authorityLabel: 'PSEB', regNo: cleaned || part });
      } else if (/\bp@sha\b|\bpasha\b/i.test(part)) {
        const cleaned = part.replace(/^p@?sha\s*[:#-]?\s*/i, '').trim();
        out.push({ id: `legacy-pec-${idx}`, authorityKey: 'pasha', authorityLabel: 'P@SHA', regNo: cleaned || part });
      } else {
        const catMatch = /\b(C-[AB1-6]|C[1-6]|Consultant)\b/i.exec(part);
        const pecCategory = catMatch
          ? catMatch[1]
              .toUpperCase()
              .replace(/^C([1-6])$/, 'C-$1')
              .replace(/^CONSULTANT$/i, 'Consultant')
          : null;
        const codesMatch = /\(([^)]+)\)/.exec(part);
        const pecCodes = codesMatch ? codesMatch[1].trim() : null;
        const remainder = part
          .replace(/\bpec\b/gi, '')
          .replace(/\b(C-[AB1-6]|C[1-6]|Consultant)\b/gi, '')
          .replace(/\([^)]*\)/g, '')
          .replace(/^[\s:#-]+|[\s:#-]+$/g, '')
          .trim();
        out.push({
          id: `legacy-pec-${idx}`,
          authorityKey: 'pec',
          authorityLabel: 'PEC',
          regNo: remainder || (!pecCategory ? part : ''),
          ...(pecCategory ? { pecCategory } : {}),
          ...(pecCodes ? { pecCodes } : {})
        });
      }
    });
  }
  return out;
}

export function syncLegacyColumnsFromRegistrations(registrations: readonly CompanyRegistration[]): {
  ntn: string | null;
  sales_tax_regs: string | null;
  secp_no: string | null;
  pec_pseb_regs: string | null;
} {
  const ntn =
    registrations
      .filter(r => r.authorityKey === 'ntn')
      .map(r => r.regNo.trim())
      .filter(Boolean)
      .join(', ') || null;
  const salesTax =
    registrations
      .filter(r => ['fbr_strn', 'pra', 'srb', 'kpra', 'bra'].includes(r.authorityKey))
      .map(r => {
        const no = r.regNo.trim();
        if (!no) return r.authorityLabel;
        if (no.toUpperCase().includes(r.authorityLabel.toUpperCase())) return no;
        return r.authorityKey === 'fbr_strn' ? no : `${r.authorityLabel}: ${no}`;
      })
      .filter(Boolean)
      .join(', ') || null;
  const secpNo =
    registrations
      .filter(r => r.authorityKey === 'secp')
      .map(r => r.regNo.trim())
      .filter(Boolean)
      .join(', ') || null;
  const pecPseb =
    registrations
      .filter(r => ['pec', 'pseb', 'pasha'].includes(r.authorityKey))
      .map(r => {
        if (r.authorityKey === 'pec') {
          const cat = r.pecCategory?.trim() ? `PEC ${r.pecCategory.trim()}` : 'PEC';
          const codes = r.pecCodes?.trim() ? `(${r.pecCodes.trim()})` : '';
          const no = r.regNo.trim();
          return [cat, codes, no].filter(Boolean).join(' ');
        }
        return [r.authorityLabel, r.regNo.trim()].filter(Boolean).join(' ');
      })
      .filter(Boolean)
      .join(', ') || null;
  return { ntn, sales_tax_regs: salesTax, secp_no: secpNo, pec_pseb_regs: pecPseb };
}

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

function isRegExpired(reg: CompanyRegistration, nowIso: string): boolean {
  if (!reg.validUntil) return false;
  return reg.validUntil.slice(0, 10) < nowIso.slice(0, 10);
}

/**
 * Evaluates Firm Vault readiness across the 5 approved Phase 1A pillars:
 * 1. Company profile (name, NTN, address, signatory)
 * 2. Statutory registrations & expiry dates (PEC, PRA/SRB/KPRA, SECP)
 * 3. Audited financials & annual turnover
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

  // 1. Company profile: prefer explicit own_primary, then any own company, else first.
  const primary =
    companies.find(c => c.firm_role === 'own_primary') ??
    companies.find(c => c.firm_role !== 'jv_partner') ??
    companies[0];
  if (!primary) {
    pillars.push({
      id: 'company_profile',
      label: 'Company profile',
      status: 'incomplete',
      detail: 'No company added yet.',
      missingItems: ['Legal name & short name', 'NTN', 'Registered address', 'Authorized signatory']
    });
  } else {
    const primaryNtn =
      primary.ntn?.trim() ||
      primary.registrations?.find(r => r.authorityKey === 'ntn' && !isRegExpired(r, nowIso))?.regNo?.trim();
    const missing: string[] = [];
    if (!primaryNtn) missing.push('NTN');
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
  const ownCompanies = companies.filter(c => c.firm_role !== 'jv_partner');
  const evalCompanies = ownCompanies.length > 0 ? ownCompanies : companies;
  const activeRegs = evalCompanies.flatMap(c => (c.registrations ?? []).filter(r => !isRegExpired(r, nowIso)));
  const expiredRegs = evalCompanies.flatMap(c => (c.registrations ?? []).filter(r => isRegExpired(r, nowIso)));
  const hasCompanyRegs =
    activeRegs.length > 0 ||
    evalCompanies.some(
      c => Boolean(c.pec_pseb_regs?.trim()) || Boolean(c.sales_tax_regs?.trim()) || Boolean(c.secp_no?.trim())
    );
  const entityType = primary?.entity_type ?? null;
  const skipSecp =
    entityType === 'sole_prop' ||
    entityType === 'partnership' ||
    entityType === 'ngo_sec42' ||
    entityType === 'university';
  const skipPec = entityType === 'sole_prop' || entityType === 'ngo_sec42' || entityType === 'university';

  if (expiredStatutory.length > 0 || expiredRegs.length > 0) {
    const expiredNames = [
      ...expiredStatutory.map(c => `Renew ${c.title}`),
      ...expiredRegs.map(r => `Renew ${r.authorityLabel}${r.regNo ? ` (${r.regNo})` : ''}`)
    ];
    pillars.push({
      id: 'statutory_registrations',
      label: 'Statutory registrations & expiry dates',
      status: 'expired',
      detail: `${expiredNames.length} registration(s) or certificate(s) expired.`,
      missingItems: expiredNames
    });
  } else if (verifiedStatutory.length > 0 || hasCompanyRegs) {
    const missing: string[] = [];
    const hasPecOrPseb =
      evalCompanies.some(c => Boolean(c.pec_pseb_regs?.trim())) ||
      activeRegs.some(r => ['pec', 'pseb', 'pasha'].includes(r.authorityKey));
    const hasTax =
      evalCompanies.some(c => Boolean(c.sales_tax_regs?.trim())) ||
      activeRegs.some(r => ['fbr_strn', 'pra', 'srb', 'kpra', 'bra'].includes(r.authorityKey));
    if (!skipPec && !hasPecOrPseb && activeRegs.length === 0) missing.push('PEC / PSEB');
    if (!hasTax && !skipPec) missing.push('Provincial tax (PRA/SRB/KPRA)');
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
    const missing: string[] = [];
    if (!skipPec) missing.push('PEC / PSEB certificate');
    missing.push('PRA / SRB / KPRA / GST');
    if (!skipSecp) missing.push('SECP incorporation');
    pillars.push({
      id: 'statutory_registrations',
      label: 'Statutory registrations & expiry dates',
      status: 'incomplete',
      detail: 'No statutory registrations verified yet.',
      missingItems: missing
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
