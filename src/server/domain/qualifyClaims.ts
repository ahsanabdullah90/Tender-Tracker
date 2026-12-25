import { factValueText } from './factRegister.js';
import { parseAmountPkr } from './eligibilityParsing.js';
import { namesForeignMoney, type Amounts, type Currency } from './qualifyText.js';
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
  /** The amounts the line names: each project is tested against them, or all together when they are combined. */
  amounts: Amounts;
  /** The currency a turnover figure must be in to be compared. */
  currency: Currency;
  /** Subject words of the line and the tender title, and of the title alone. */
  sectorWords: string[];
  subjectWords: string[];
}

export interface Claimed {
  claims: QualifyClaim[];
  /** Null when nothing at all is recorded for the team. */
  strict: number | null;
  accepted: number | null;
  /** When the line asks for a value of all the projects together: what is needed and what each reading reaches. */
  combined?: { need: number; strict: number; accepted: number };
}

/** Counts add up across a joint venture's members; years in business and certifications do not. */
const ADDS_UP: readonly ClaimSource[] = ['students_assessed', 'assessment_sittings', 'professional_staff'];
/** Work delivered also adds up across the years of a period; a head count does not. */
const ADDS_OVER_YEARS: readonly ClaimSource[] = ['students_assessed', 'assessment_sittings'];

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const money = (n: number, currency: Currency) =>
  `${currency === 'other' ? 'Foreign currency' : currency} ${n.toLocaleString('en-US')}`;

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

/** Turnover has one home, the company record (EX-1a), and is taken as proven from there. */
function fromTurnover(req: ClaimRequest, ctx: ClaimContext): Claimed {
  const claims: QualifyClaim[] = [];
  const amounts: number[] = [];
  for (const company of ctx.companies) {
    const written = company.turnover ?? '';
    const amount = parseAmountPkr(written);
    // A figure in another currency than the line asks for is not converted, so it is not compared.
    const currency: Currency = !namesForeignMoney(written) ? 'PKR' : /usd|dollar|\$/i.test(written) ? 'USD' : 'other';
    if (amount == null || currency !== req.currency) continue;
    amounts.push(amount);
    claims.push({
      company: company.name,
      label: 'Annual turnover (company record)',
      value: money(amount, currency),
      proof: 'from company record; no file checked',
      page: null,
      counts_strict: true,
      counts_accepted: true,
      tests: []
    });
  }
  const total = amounts.length ? sum(amounts) : null;
  return { claims, strict: total, accepted: total };
}

const yearsBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / (365.25 * 86_400_000);

/** Words that many tenders and clients share, so they never show that two pieces of work are alike. */
const GENERAL_WORDS = new Set(
  (
    'government govt department supported support completion certificate agency hiring public sector client ' +
    'consultancy consultant provision procurement program programme development organisation organization authority ' +
    'ministry board commission office district province provincial punjab sindh balochistan khyber pakhtunkhwa ' +
    'pakistan federal national islamabad proposal request tender rfp eoi phase lot package various conducting ' +
    'conduct preparation implementation'
  ).split(' ')
);

/** The words the project's own title, sector and description share with the wanted ones. The client is left out. */
function sameSubject(project: FirmProject, wanted: readonly string[]): boolean | null {
  const words = wanted.filter(w => !GENERAL_WORDS.has(w));
  if (!words.length) return null;
  return sharedWords({ ...project, client: '' }, words).length > 0;
}

/** One project against the line's tests. A record that does not say never passes a test strictly. */
function testProject(project: FirmProject, req: ClaimRequest, today: string) {
  const finished = project.end_date ? project.end_date <= today : null;
  const loose = sameSubject(project, req.sectorWords);
  // "Proven" needs the tender's own subject, not only a word from the line.
  const close = sameSubject(project, req.subjectWords);
  const tests: QualifyTest[] = [{ name: 'Finished', ok: finished }];
  // Work still under way is inside any period, but never counts strictly because it is not finished.
  const inPeriod =
    !req.recentYears || finished === false
      ? true
      : finished === null
        ? null
        : yearsBetween(project.end_date as string, today) <= req.recentYears;
  if (req.recentYears) tests.push({ name: `Within ${req.recentYears} years`, ok: inPeriod });

  const values: (boolean | null)[] = [];
  if (!req.amounts.combined) {
    for (const { value: need, currency, role } of req.amounts.list) {
      const have = currency === 'PKR' ? (project.value_pkr ?? null) : null;
      const ok = have == null ? null : role === 'min' ? have >= need : have <= need;
      values.push(ok);
      tests.push({ name: `At ${role === 'min' ? 'least' : 'most'} ${money(need, currency)}`, ok });
    }
  }
  if (req.amounts.unread) {
    values.push(null);
    tests.push({ name: 'Value asked for (could not be read)', ok: null });
  }
  tests.push({ name: 'Similar subject', ok: close });
  tests.push({ name: 'Completion certificate', ok: Boolean(project.certificate_item_id) });
  const certified = Boolean(project.certificate_item_id);
  return {
    similar: loose !== false,
    tests,
    strict: close === true && finished === true && inPeriod === true && values.every(v => v === true) && certified,
    accepted: loose !== false && !values.includes(false) && inPeriod !== false
  };
}

function fromProjects(req: ClaimRequest, ctx: ClaimContext): Claimed {
  const found: { claim: QualifyClaim; value: number }[] = [];
  let recorded = false;
  for (const company of ctx.companies) {
    for (const project of ctx.projects.filter(p => p.company_id === company.id)) {
      recorded = true;
      const result = testProject(project, req, ctx.today);
      if (!result.similar) continue;
      found.push({
        value: project.value_pkr ?? 0,
        claim: {
          company: company.name,
          label: project.title,
          value: project.value_pkr != null ? money(project.value_pkr, 'PKR') : 'Value not recorded',
          proof: project.certificate_item_id ? ctx.proofTitle(project.certificate_item_id) : null,
          page: null,
          counts_strict: result.strict,
          counts_accepted: result.accepted,
          tests: result.tests
        }
      });
    }
  }
  const claims = found
    .map(f => f.claim)
    .sort(
      (a, b) =>
        Number(b.counts_strict) - Number(a.counts_strict) || Number(b.counts_accepted) - Number(a.counts_accepted)
    );
  const out: Claimed = {
    claims,
    strict: recorded ? claims.filter(c => c.counts_strict).length : null,
    accepted: recorded ? claims.filter(c => c.counts_accepted).length : null
  };
  const [need] = req.amounts.list;
  if (req.amounts.combined && need) {
    const total = (counts: (c: QualifyClaim) => boolean) =>
      need.currency === 'PKR' ? sum(found.filter(f => counts(f.claim)).map(f => f.value)) : 0;
    out.combined = {
      need: need.value,
      strict: total(c => c.counts_strict),
      accepted: total(c => c.counts_accepted)
    };
  }
  return out;
}
export function claimsFor(req: ClaimRequest, ctx: ClaimContext): Claimed {
  if (req.source === 'projects') return fromProjects(req, ctx);
  if (req.source === 'turnover') return fromTurnover(req, ctx);
  return fromFacts(req, ctx);
}
