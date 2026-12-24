import { factValueText } from './factRegister.js';
import { parseAmountPkr } from './eligibilityParsing.js';
import { sharedWords } from './projectRanking.js';
import type { ClaimSource } from './qualifyRules.js';
import type { FirmFact } from '../../shared/factTypes.js';
import type { FirmProject } from '../../shared/firmProjects.js';
import type { QualifyClaim, QualifyMode, QualifyTest } from '../../shared/qualify.js';

/** The recorded figures and projects behind one line (EX-1b), each with its proof and whether it counts. */

export interface TeamCompany {
  id: string;
  name: string;
  /** The turnover as written on the company record. */
  turnover: string | null;
}

export interface ClaimContext {
  companies: TeamCompany[];
  facts: FirmFact[];
  projects: FirmProject[];
  /** The Vault file's title, for a proof or a completion certificate. */
  proofTitle: (itemId: string) => string | null;
  /** `YYYY-MM-DD`. */
  today: string;
}

export interface ClaimRequest {
  source: ClaimSource;
  /** The line's own words. */
  text: string;
  recentYears: number | null;
  minValuePkr: number | null;
  sectorWords: string[];
}

export interface Claimed {
  claims: QualifyClaim[];
  /** Null when nothing at all is recorded for the team. */
  strict: number | null;
  accepted: number | null;
}

/** Counts add up across a joint venture's members; years in business and certifications do not. */
const ADDS_UP: readonly ClaimSource[] = ['students_assessed', 'assessment_sittings', 'professional_staff'];
/** Work delivered also adds up across the years of a period; a head count does not. */
const ADDS_OVER_YEARS: readonly ClaimSource[] = ['students_assessed', 'assessment_sittings'];

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const rupees = (n: number) => `PKR ${n.toLocaleString('en-US')}`;

/** The facts of one company that count under one mode: the period the line sets, else the latest year. */
function chosenFacts(rows: FirmFact[], req: ClaimRequest, today: string, mode: QualifyMode) {
  const eligible = rows.filter(
    f => f.value_number != null && (mode === 'accepted' || (f.proof_item_id && f.completion !== 'ongoing'))
  );
  if (!eligible.length) return { facts: [] as FirmFact[], value: null };
  const yearOf = (f: FirmFact) => f.period_year ?? 0;
  const since = req.recentYears ? Number(today.slice(0, 4)) - req.recentYears : null;
  const perYear = /\b(annual(ly)?|per year|a year|each year)\b/i.test(req.text);
  const years = new Map<number, FirmFact[]>();
  for (const f of eligible) {
    if (since != null && yearOf(f) < since) continue;
    years.set(yearOf(f), [...(years.get(yearOf(f)) ?? []), f]);
  }
  const totals = [...years].map(([year, facts]) => ({
    year,
    facts,
    value: sum(facts.map(f => f.value_number as number))
  }));
  if (!totals.length) return { facts: [] as FirmFact[], value: null };
  if (since != null && ADDS_OVER_YEARS.includes(req.source) && !perYear) {
    return { facts: totals.flatMap(t => t.facts), value: sum(totals.map(t => t.value)) };
  }
  const best = totals.sort((a, b) =>
    since != null || perYear ? b.value - a.value || b.year - a.year : b.year - a.year
  )[0];
  return { facts: best.facts, value: best.value };
}

function fromFacts(req: ClaimRequest, ctx: ClaimContext): Claimed {
  const claims: QualifyClaim[] = [];
  const values: Record<QualifyMode, number[]> = { strict: [], accepted: [] };
  let recorded = false;
  for (const company of ctx.companies) {
    const rows = ctx.facts.filter(f => f.company_id === company.id && f.fact_key === req.source);
    if (!rows.length) continue;
    recorded = true;
    const strict = chosenFacts(rows, req, ctx.today, 'strict');
    const accepted = chosenFacts(rows, req, ctx.today, 'accepted');
    if (strict.value != null) values.strict.push(strict.value);
    if (accepted.value != null) values.accepted.push(accepted.value);
    for (const fact of new Set([...accepted.facts, ...strict.facts])) {
      const when = [fact.period_year, fact.completion === 'not_applicable' ? null : fact.completion];
      claims.push({
        company: company.name,
        label: [fact.label, when.filter(Boolean).join(', ')].filter(Boolean).join(' '),
        value: factValueText(fact),
        proof: fact.proof_title,
        page: fact.proof_page,
        counts_strict: strict.facts.includes(fact),
        counts_accepted: accepted.facts.includes(fact),
        tests: []
      });
    }
  }
  const combine = (list: number[]) => (ADDS_UP.includes(req.source) ? sum(list) : Math.max(0, ...list));
  return {
    claims,
    strict: recorded ? combine(values.strict) : null,
    accepted: recorded ? combine(values.accepted) : null
  };
}

/** The company record holds turnover with no proof file, so it is never counted strictly. */
function fromTurnover(ctx: ClaimContext): Claimed {
  const claims: QualifyClaim[] = [];
  const amounts: number[] = [];
  for (const company of ctx.companies) {
    const amount = parseAmountPkr(company.turnover);
    if (amount == null) continue;
    amounts.push(amount);
    claims.push({
      company: company.name,
      label: 'Annual turnover (company record)',
      value: rupees(amount),
      proof: null,
      page: null,
      counts_strict: false,
      counts_accepted: true,
      tests: []
    });
  }
  return { claims, strict: amounts.length ? 0 : null, accepted: amounts.length ? sum(amounts) : null };
}

const yearsBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / (365.25 * 86_400_000);

/** One project against the line's tests. A record that does not say never passes a test strictly. */
function testProject(project: FirmProject, req: ClaimRequest, today: string) {
  const finished = project.end_date ? project.end_date <= today : null;
  const similar = req.sectorWords.length === 0 || sharedWords(project, req.sectorWords).length > 0;
  const tests: QualifyTest[] = [{ name: 'Finished', ok: finished }];
  // Work still under way is inside any period, but never counts strictly because it is not finished.
  const inPeriod =
    !req.recentYears || finished === false
      ? true
      : finished === null
        ? null
        : yearsBetween(project.end_date as string, today) <= req.recentYears;
  if (req.recentYears) tests.push({ name: `Within ${req.recentYears} years`, ok: inPeriod });
  const value = project.value_pkr ?? null;
  const above = !req.minValuePkr ? true : value == null ? null : value >= req.minValuePkr;
  if (req.minValuePkr) tests.push({ name: `At least ${rupees(req.minValuePkr)}`, ok: above });
  tests.push({ name: 'Similar subject', ok: similar });
  tests.push({ name: 'Completion certificate', ok: Boolean(project.certificate_item_id) });
  return {
    similar,
    tests,
    strict: similar && finished === true && inPeriod === true && above === true && Boolean(project.certificate_item_id),
    accepted: similar && above !== false && inPeriod !== false
  };
}

function fromProjects(req: ClaimRequest, ctx: ClaimContext): Claimed {
  const claims: QualifyClaim[] = [];
  let recorded = false;
  for (const company of ctx.companies) {
    for (const project of ctx.projects.filter(p => p.company_id === company.id)) {
      recorded = true;
      const result = testProject(project, req, ctx.today);
      if (!result.similar) continue;
      claims.push({
        company: company.name,
        label: project.title,
        value: project.value_pkr != null ? rupees(project.value_pkr) : 'Value not recorded',
        proof: project.certificate_item_id ? ctx.proofTitle(project.certificate_item_id) : null,
        page: null,
        counts_strict: result.strict,
        counts_accepted: result.accepted,
        tests: result.tests
      });
    }
  }
  claims.sort(
    (a, b) => Number(b.counts_strict) - Number(a.counts_strict) || Number(b.counts_accepted) - Number(a.counts_accepted)
  );
  return {
    claims,
    strict: recorded ? claims.filter(c => c.counts_strict).length : null,
    accepted: recorded ? claims.filter(c => c.counts_accepted).length : null
  };
}

export function claimsFor(req: ClaimRequest, ctx: ClaimContext): Claimed {
  if (req.source === 'projects') return fromProjects(req, ctx);
  if (req.source === 'turnover') return fromTurnover(ctx);
  return fromFacts(req, ctx);
}
