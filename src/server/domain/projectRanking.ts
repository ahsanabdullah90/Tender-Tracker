import type { RfpEligibilityClause } from '../../shared/eligibility.js';
import type { FirmProject, ProjectRankCriteria, ProjectRankResult, RankedProject } from '../../shared/firmProjects.js';

/**
 * Picks the best past projects for an RFP's "similar assignments" criterion (V1). Pure: the same projects and
 * criteria always give the same order, and every rank carries plain reasons the operator can check.
 */

const STOP_WORDS = new Set(
  (
    'the and for with from that this have has are was were been will shall must should may any all each every per ' +
    'least more than such not nor but who whom whose which what when where into onto over under about between ' +
    'similar assignment assignments project projects work works contract contracts experience years year minimum ' +
    'maximum value values completed complete last past recent firm firms bidder bidders consultant consultants ' +
    'consulting services service pkr million billion nature size scope relevant related executed carried out'
  ).split(' ')
);

const FUNDERS: Array<[RegExp, string]> = [
  [/\bworld bank\b|\bibrd\b/i, 'World Bank'],
  // IDA is a standalone capital word only, so names such as Ida or Aida do not match.
  [/\bIDA\b/, 'World Bank'],
  [/\basian development bank\b|\badb\b/i, 'Asian Development Bank'],
  [/\busaid\b/i, 'USAID'],
  [/\bfcdo\b|\bdfid\b/i, 'FCDO'],
  [/\bunicef\b/i, 'UNICEF'],
  [/\bundp\b/i, 'UNDP'],
  [/\bgiz\b/i, 'GIZ'],
  [/\bjica\b/i, 'JICA'],
  [/\bislamic development bank\b|\bisdb\b/i, 'Islamic Development Bank'],
  [/\bunesco\b/i, 'UNESCO']
];

const PROVINCES: Array<[RegExp, string]> = [
  [/\bkhyber pakhtunkhwa\b|\bkpk\b|\bkp\b/i, 'Khyber Pakhtunkhwa'],
  [/\bpunjab\b/i, 'Punjab'],
  [/\bsindh\b/i, 'Sindh'],
  [/\bbalochistan\b/i, 'Balochistan'],
  [/\bislamabad\b/i, 'Islamabad'],
  [/\bazad\b|\bajk\b/i, 'Azad Jammu and Kashmir'],
  [/\bgilgit\b/i, 'Gilgit-Baltistan']
];

/** The funder named in a text, or null. */
export const detectFunder = (text: string): string | null => FUNDERS.find(([re]) => re.test(text))?.[1] ?? null;

/** The province named in a text, or null. */
export const detectProvince = (text: string): string | null => PROVINCES.find(([re]) => re.test(text))?.[1] ?? null;

/** Lower-case words of three letters or more, without filler words, plural "s" removed. */
export function projectWords(text: string | null | undefined): string[] {
  const words = (text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(w => w.length >= 3 && !STOP_WORDS.has(w))
    .map(w => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
  return [...new Set(words)];
}

/** What a similar-projects clause and its tender ask for, read from the clause text and the tender title. */
export function buildProjectCriteria(input: {
  clause?: RfpEligibilityClause | null;
  tenderTitle?: string | null;
  organization?: string | null;
}): ProjectRankCriteria {
  const clauseText = input.clause?.requirement ?? '';
  const all = `${clauseText} ${input.tenderTitle ?? ''} ${input.organization ?? ''}`;
  const recent = /(?:last|past|preceding|previous)\s+(\d{1,2})\s+years?/i.exec(clauseText);
  return {
    sectorWords: projectWords(`${clauseText} ${input.tenderTitle ?? ''}`),
    count: input.clause?.count ?? null,
    minValuePkr: input.clause?.minProjectValuePkr ?? null,
    funder: detectFunder(all),
    province: detectProvince(all),
    recentYears: recent ? Number(recent[1]) : null
  };
}

const sameText = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.toLowerCase().includes(b.toLowerCase()));

const yearsBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / (365.25 * 86_400_000);

const money = (n: number) => `PKR ${(n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 })}M`;

/** The subject words a project shares with the RFP (the first 12 are compared). */
export function sharedWords(project: FirmProject, sectorWords: readonly string[]): string[] {
  const haystack = new Set(
    projectWords(`${project.title} ${project.sector ?? ''} ${project.description ?? ''} ${project.client ?? ''}`)
  );
  return sectorWords.slice(0, 12).filter(w => haystack.has(w));
}

function rankOne(project: FirmProject, c: ProjectRankCriteria, today: string): RankedProject {
  const reasons: string[] = [];
  let score = 0;
  let qualifies = true;

  const wanted = c.sectorWords.slice(0, 12);
  const hits = sharedWords(project, c.sectorWords);
  // With no subject words from the RFP there is nothing to compare, so every project can be similar.
  const similar = wanted.length === 0 || hits.length > 0;
  if (wanted.length > 0 && hits.length > 0) {
    score += Math.round(45 * Math.min(1, hits.length / Math.min(wanted.length, 4)));
    reasons.push(`Same subject: ${hits.slice(0, 4).join(', ')}`);
  } else if (wanted.length > 0) {
    reasons.push('No words in common with the RFP subject');
  }

  if (c.minValuePkr && c.minValuePkr > 0) {
    if (project.value_pkr && project.value_pkr >= c.minValuePkr) {
      score += 20;
      reasons.push(`Value ${money(project.value_pkr)} meets the ${money(c.minValuePkr)} minimum`);
    } else if (project.value_pkr) {
      qualifies = false;
      reasons.push(`Value ${money(project.value_pkr)} is below the ${money(c.minValuePkr)} minimum`);
    } else {
      qualifies = false;
      reasons.push('Value not recorded, so it cannot be shown to meet the minimum');
    }
  } else if (project.value_pkr) {
    score += 10;
    reasons.push(`Value ${money(project.value_pkr)}`);
  }

  if (c.funder && sameText(project.funder, c.funder)) {
    score += 10;
    reasons.push(`Same funder: ${c.funder}`);
  }
  if (c.province && sameText(project.province, c.province)) {
    score += 8;
    reasons.push(`Same province: ${c.province}`);
  }

  if (project.end_date && project.end_date <= today) {
    const age = yearsBetween(project.end_date, today);
    const window = c.recentYears && c.recentYears > 0 ? c.recentYears : 10;
    if (age <= window) {
      score += c.recentYears ? 12 : 6;
      reasons.push(`Completed ${project.end_date.slice(0, 7)}, within ${window} years`);
    } else {
      if (c.recentYears) qualifies = false;
      reasons.push(`Completed ${project.end_date.slice(0, 7)}, older than ${window} years`);
    }
  } else {
    // The RFP asks for recent, finished work: a running project or one with no date cannot be shown to meet it.
    if (c.recentYears) qualifies = false;
    reasons.push(project.end_date ? 'Still running' : 'No completion date recorded');
  }

  if (project.role === 'lead' || (project.jv_share_pct ?? 0) >= 50) {
    score += 5;
    reasons.push(project.role === 'lead' ? 'Done as the lead firm' : `JV share ${project.jv_share_pct}%`);
  }
  if (project.certificate_item_id) {
    score += 5;
    reasons.push('Completion certificate on file');
  }

  score = Math.min(100, score);
  return { project, score: qualifies && similar ? score : Math.round(score / 2), qualifies, similar, reasons };
}

/** Best projects first: those that meet the RFP's minimums, then by score, then the most recently finished. */
export function rankProjects(projects: FirmProject[], criteria: ProjectRankCriteria, today: string): ProjectRankResult {
  const ranked = projects
    .map(p => rankOne(p, criteria, today))
    .sort(
      (a, b) =>
        Number(b.qualifies && b.similar) - Number(a.qualifies && a.similar) ||
        b.score - a.score ||
        (b.project.end_date ?? '').localeCompare(a.project.end_date ?? '')
    );
  const want = Math.min(5, Math.max(3, (criteria.count ?? 2) + 1));
  return { best: ranked.slice(0, want), considered: projects.length, criteria };
}
