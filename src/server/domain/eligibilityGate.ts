import type {
  EligibilityClauseResult,
  EligibilityReport,
  RfpEligibilityClause,
  RfpEligibilityRules
} from '../../shared/eligibility.js';
import type { CompanyProfile, FirmRole, KnowledgeCard } from '../../shared/types.js';
import { citationSuffix, parseAmountPkr, pecCategoryLabel, pecCategoryRank } from './eligibilityParsing.js';

/** One firm's Vault facts, read once so every clause is checked against the same records. */
interface FirmFacts {
  name: string;
  firmRole: FirmRole;
  /** Registration facts: a label for the report and the lower-case text a requirement is searched in. */
  registrations: Array<{ label: string; text: string }>;
  /** Statutory cards that have expired: they never count, but a gap says so. */
  expired: string[];
  pecRank: number | null;
  pecEvidence: string | null;
  turnoverPkr: number | null;
  projects: Array<{ title: string; valuePkr: number | null }>;
}

const MACHINE_KINDS = new Set(['registration', 'pec_category', 'turnover', 'similar_projects']);

function isExpired(card: KnowledgeCard, today: string): boolean {
  return Boolean(card.valid_until) && String(card.valid_until).slice(0, 10) < today;
}

function cardText(card: KnowledgeCard): string {
  return `${card.title} ${JSON.stringify(card.fields ?? {})}`;
}

function projectValue(card: KnowledgeCard): number | null {
  const f = card.fields ?? {};
  return parseAmountPkr(f.value_pkr ?? f.value ?? f.contract_value ?? f.amount);
}

function readFirmFacts(company: CompanyProfile, cards: KnowledgeCard[], today: string): FirmFacts {
  const mine = cards.filter(c => c.company_id === company.id && c.verified === 1);
  const statutory = mine.filter(c => c.card_type === 'statutory_proof');
  const active = statutory.filter(c => !isExpired(c, today));
  const registrations: FirmFacts['registrations'] = [];
  const expiredRegs: string[] = [];
  let pecRank: number | null = null;
  let pecEvidence: string | null = null;

  const structured = company.registrations ?? [];
  if (structured.length > 0) {
    for (const reg of structured) {
      const validUntil = reg.validUntil ? String(reg.validUntil).slice(0, 10) : '';
      if (validUntil && validUntil < today) {
        expiredRegs.push(`${reg.authorityLabel}${reg.regNo ? ` ${reg.regNo}` : ''} (expired ${validUntil})`);
        continue;
      }
      const until = validUntil ? ` (valid to ${validUntil})` : '';
      const pecCat = reg.pecCategory?.trim() ?? '';
      const pecCodes = reg.pecCodes?.trim() ?? '';
      const regNo = reg.regNo?.trim() ?? '';
      const label =
        reg.authorityKey === 'pec'
          ? `${pecCat ? `PEC ${pecCat}` : 'PEC'}${pecCodes ? ` (${pecCodes})` : ''}${regNo ? ` ${regNo}` : ''}${until}`
          : `${reg.authorityLabel}${regNo ? ` ${regNo}` : ''}${until}`;
      const extraTokens =
        reg.authorityKey === 'fbr_strn'
          ? 'sales tax strn gst'
          : reg.authorityKey === 'ntn'
            ? 'ntn national tax'
            : reg.authorityKey === 'secp'
              ? 'secp'
              : '';
      const text =
        `${reg.authorityKey} ${reg.authorityLabel} ${regNo} ${pecCat} ${pecCodes} ${extraTokens}`.toLowerCase();
      registrations.push({ label, text });

      if (reg.authorityKey === 'pec') {
        const rank = pecCategoryRank(`${pecCat} ${regNo} ${reg.authorityLabel}`);
        if (rank !== null && (pecRank === null || rank < pecRank)) {
          pecRank = rank;
          pecEvidence = `PEC ${pecCategoryLabel(rank)} on the company profile${until}`;
        }
      }
    }
  } else {
    const add = (label: string, value: string | null | undefined) => {
      if (value && value.trim())
        registrations.push({ label: `${label} ${value.trim()}`, text: `${label} ${value}`.toLowerCase() });
    };
    add('NTN', company.ntn);
    add('Sales tax registration', company.sales_tax_regs);
    add('SECP', company.secp_no);
    add('PEC/PSEB', company.pec_pseb_regs);
    pecRank = pecCategoryRank(company.pec_pseb_regs);
    pecEvidence = pecRank !== null ? `PEC ${pecCategoryLabel(pecRank)} on the company profile` : null;
  }

  for (const card of active) {
    const until = card.valid_until ? ` (valid to ${String(card.valid_until).slice(0, 10)})` : '';
    registrations.push({ label: `${card.title}${until}`, text: cardText(card).toLowerCase() });
  }

  for (const card of active) {
    const text = cardText(card);
    if (!/\bpec\b|engineering council/i.test(text)) continue;
    const rank = pecCategoryRank(text);
    if (rank !== null && (pecRank === null || rank < pecRank)) {
      pecRank = rank;
      pecEvidence = `${card.title} (PEC ${pecCategoryLabel(rank)}${card.valid_until ? `, valid to ${String(card.valid_until).slice(0, 10)}` : ''})`;
    }
  }

  return {
    name: company.short_name || company.legal_name,
    firmRole: company.firm_role ?? 'own_primary',
    registrations,
    expired: [
      ...expiredRegs,
      ...statutory
        .filter(c => isExpired(c, today))
        .map(c => `${c.title} (expired ${String(c.valid_until).slice(0, 10)})`)
    ],
    pecRank,
    pecEvidence,
    turnoverPkr: parseAmountPkr(company.annual_turnover_pkr),
    projects: mine
      .filter(c => c.card_type === 'project_credential')
      .map(c => ({ title: c.title, valuePkr: projectValue(c) }))
  };
}

/** The word a requirement names, mapped to where the Vault keeps that registration. */
function matchRegistration(firm: FirmFacts, requirement: string): string | null {
  const req = requirement.toLowerCase();
  const find = (test: (text: string) => boolean) => firm.registrations.find(r => test(r.text))?.label ?? null;
  if (/\bntn\b|national tax/.test(req)) return find(t => t.includes('ntn'));
  if (/\bsecp\b/.test(req)) return find(t => /\bsecp\b/.test(t));
  const provincial = /\b(kpra|pra|srb|bra|fbr)\b/.exec(req)?.[1];
  if (provincial) return find(t => new RegExp(`\\b${provincial}\\b`).test(t));
  if (/sales tax|\bgst\b|\bstrn\b/.test(req))
    return find(t => /sales tax|\bgst\b|\bstrn\b|\bpra\b|\bsrb\b|\bkpra\b/.test(t));
  const token = req.replace(/[^a-z0-9]/g, '');
  return token.length >= 3 ? find(t => t.replace(/[^a-z0-9]/g, '').includes(token)) : null;
}

interface ClauseCheck {
  status: EligibilityClauseResult['status'];
  by: string | null;
  evidence: string[];
  note: string;
}

const money = (n: number) => `PKR ${(n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 })}M`;

/** Checks one clause for a lead alone (`team` of 1) or a lead with a JV partner (`team` of 2). */
function checkClause(clause: RfpEligibilityClause, team: FirmFacts[]): ClauseCheck {
  const [lead, partner] = team;
  const via = (met: boolean, metByLead: boolean, check: Omit<ClauseCheck, 'status' | 'by'>, by: string): ClauseCheck =>
    met ? { status: metByLead ? 'met' : 'met_with_jv', by, ...check } : { status: 'gap', by: null, ...check };

  if (clause.kind === 'registration') {
    const name = clause.value || clause.requirement;
    const leadHit = matchRegistration(lead, name);
    const partnerHit = partner ? matchRegistration(partner, name) : null;
    const hit = leadHit ?? partnerHit;
    const expired = team.flatMap(f => f.expired).filter(e => e.toLowerCase().includes(name.toLowerCase().slice(0, 4)));
    return via(
      Boolean(hit),
      Boolean(leadHit),
      {
        evidence: hit ? [hit] : [],
        note: hit
          ? ''
          : `Needs ${name}; no valid verified record in the Vault${expired.length ? ` (${expired[0]})` : ''}`
      },
      leadHit ? lead.name : (partner?.name ?? lead.name)
    );
  }

  if (clause.kind === 'pec_category') {
    const need = pecCategoryRank(clause.value ?? clause.requirement);
    if (need === null)
      return { status: 'check', by: null, evidence: [], note: 'PEC category could not be read; confirm by hand' };
    const best = team.filter(f => f.pecRank !== null).sort((a, b) => (a.pecRank ?? 9) - (b.pecRank ?? 9))[0];
    const met = best !== undefined && (best.pecRank ?? 9) <= need;
    return via(
      met,
      best === lead,
      {
        evidence: met && best.pecEvidence ? [best.pecEvidence] : [],
        note: met
          ? ''
          : best?.pecRank != null
            ? `Needs PEC ${pecCategoryLabel(need)}; Vault holds ${pecCategoryLabel(best.pecRank)}`
            : `Needs PEC ${pecCategoryLabel(need)}; no PEC category in the Vault`
      },
      best?.name ?? lead.name
    );
  }

  if (clause.kind === 'turnover') {
    const need = clause.amountPkr;
    if (!need)
      return { status: 'check', by: null, evidence: [], note: 'Turnover amount could not be read; confirm by hand' };
    const leadTurnover = lead.turnoverPkr ?? 0;
    const total = team.reduce((sum, f) => sum + (f.turnoverPkr ?? 0), 0);
    const met = total >= need;
    return via(
      met,
      leadTurnover >= need,
      {
        evidence: met
          ? team.filter(f => f.turnoverPkr).map(f => `${f.name} turnover ${money(f.turnoverPkr ?? 0)}`)
          : [],
        note: met
          ? ''
          : `Needs average turnover ${money(need)}; Vault holds ${total > 0 ? money(total) : 'no turnover figure'}`
      },
      leadTurnover >= need ? lead.name : team.map(f => f.name).join(' + ')
    );
  }

  if (clause.kind === 'similar_projects') {
    const need = clause.count ?? 1;
    const floor = clause.minProjectValuePkr ?? 0;
    const qualifying = (f: FirmFacts) => f.projects.filter(p => floor === 0 || (p.valuePkr ?? 0) >= floor);
    const leadHits = qualifying(lead);
    const all = team.flatMap(qualifying);
    const met = all.length >= need;
    return via(
      met,
      leadHits.length >= need,
      {
        evidence: met ? all.slice(0, 5).map(p => p.title) : [],
        note: met
          ? ''
          : `Needs ${need} similar project(s)${floor ? ` of ${money(floor)} or more` : ''}; Vault has ${all.length} verified`
      },
      leadHits.length >= need ? lead.name : team.map(f => f.name).join(' + ')
    );
  }

  return { status: 'check', by: null, evidence: [], note: 'A person has to confirm this one' };
}

function evaluateTeam(rules: RfpEligibilityRules, team: FirmFacts[]): EligibilityClauseResult[] {
  return rules.clauses.map(clause => {
    const check = checkClause(clause, team);
    return { ...clause, ...check, note: check.note ? `${check.note}${citationSuffix(clause.citation)}` : '' };
  });
}

const machineStatuses = (results: EligibilityClauseResult[]) => results.filter(r => MACHINE_KINDS.has(r.kind));
const allMet = (results: EligibilityClauseResult[]) => machineStatuses(results).every(r => r.status !== 'gap');
const soloMetCount = (results: EligibilityClauseResult[]) =>
  machineStatuses(results).filter(r => r.status === 'met').length;

export interface EvaluateEligibilityInput {
  rules: RfpEligibilityRules;
  companies: CompanyProfile[];
  /** Verified cards only; unverified cards never count. */
  cards: KnowledgeCard[];
  model: string;
  now?: Date;
}

/**
 * Does the Vault meet the RFP's knockout clauses? Tries each company on its own first, then each company paired
 * with one JV partner (unless the RFP bars JVs), and reports the best answer with the evidence for each clause.
 * Matching is plain rules, so it needs no AI and no Vault data leaves this machine.
 */
export function evaluateEligibility(input: EvaluateEligibilityInput): EligibilityReport {
  const { rules, companies, cards, model } = input;
  const today = (input.now ?? new Date()).toISOString().slice(0, 10);
  const base = { generated_at: (input.now ?? new Date()).toISOString(), model, rules };
  const confirmCount = rules.clauses.filter(c => !MACHINE_KINDS.has(c.kind)).length;
  const toConfirm = confirmCount > 0 ? ` ${confirmCount} other clause(s) need a person to confirm.` : '';

  if (companies.length === 0) {
    return {
      ...base,
      verdict: 'unclear',
      summary: 'Add your company to Firm Vault to check eligibility.',
      lead: null,
      partner: null,
      clauses: evaluateTeam(rules, [emptyFirm()])
    };
  }
  if (!rules.clauses.some(c => MACHINE_KINDS.has(c.kind))) {
    return {
      ...base,
      verdict: 'unclear',
      summary: `No checkable knockout clauses found in the RFP text.${toConfirm}`,
      lead: null,
      partner: null,
      clauses: evaluateTeam(rules, [emptyFirm()])
    };
  }

  const firms = companies.map(c => readFirmFacts(c, cards, today));
  const ownFirms = firms
    .filter(f => f.firmRole !== 'jv_partner')
    .sort((a, b) => (a.firmRole === 'own_primary' ? 0 : 1) - (b.firmRole === 'own_primary' ? 0 : 1));

  if (ownFirms.length === 0) {
    return {
      ...base,
      verdict: 'knockout_gap',
      summary: `Add an Own Company (Primary or Sister) to Firm Vault; JV partners cannot qualify solo.${toConfirm}`,
      lead: null,
      partner: null,
      clauses: evaluateTeam(rules, [emptyFirm()])
    };
  }

  const solo = ownFirms.map(f => ({ firm: f, results: evaluateTeam(rules, [f]) }));
  const winner = solo.find(s => allMet(s.results));
  if (winner) {
    return {
      ...base,
      verdict: 'eligible_solo',
      summary: `Eligible solo: ${winner.firm.name} meets every checkable clause.${toConfirm}`,
      lead: winner.firm.name,
      partner: null,
      clauses: winner.results
    };
  }

  if (rules.jv.allowed !== false && (rules.jv.maxPartners === null || rules.jv.maxPartners >= 2)) {
    const pairs = ownFirms.flatMap(lead => firms.filter(p => p !== lead).map(partner => ({ lead, partner })));
    const ranked = pairs
      .map(p => ({ ...p, results: evaluateTeam(rules, [p.lead, p.partner]) }))
      .filter(p => allMet(p.results))
      .sort((a, b) => {
        const leadDiff = (a.lead.firmRole === 'own_primary' ? 0 : 1) - (b.lead.firmRole === 'own_primary' ? 0 : 1);
        if (leadDiff !== 0) return leadDiff;
        return soloMetCount(b.results) - soloMetCount(a.results);
      });
    if (ranked.length > 0) {
      const best = ranked[0];
      const share = rules.jv.leadSharePct
        ? ` The RFP wants the lead to hold at least ${rules.jv.leadSharePct}%${citationSuffix(rules.jv.citation)}.`
        : '';
      return {
        ...base,
        verdict: 'eligible_jv',
        summary: `Eligible with JV: ${best.lead.name} + ${best.partner.name} together meet every checkable clause.${share}${toConfirm}`,
        lead: best.lead.name,
        partner: best.partner.name,
        clauses: best.results
      };
    }
  }

  const closest = solo.reduce((a, b) => (soloMetCount(b.results) > soloMetCount(a.results) ? b : a));
  const gaps = closest.results.filter(r => r.status === 'gap');
  const jvNote = rules.jv.allowed === false ? ` JV is not allowed${citationSuffix(rules.jv.citation)}.` : '';
  return {
    ...base,
    verdict: 'knockout_gap',
    summary: `Knockout gap: ${gaps[0]?.note || gaps[0]?.requirement}${gaps.length > 1 ? ` (+${gaps.length - 1} more)` : ''}.${jvNote}${toConfirm}`,
    lead: closest.firm.name,
    partner: null,
    clauses: closest.results
  };
}

function emptyFirm(): FirmFacts {
  return {
    name: 'Firm Vault',
    firmRole: 'own_primary',
    registrations: [],
    expired: [],
    pecRank: null,
    pecEvidence: null,
    turnoverPkr: null,
    projects: []
  };
}
