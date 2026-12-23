import {
  DEGREE_LEVELS,
  type DegreeLevel,
  type FirmPerson,
  type KeyPosition,
  type PersonCandidate,
  type PersonnelMatchResult,
  type PositionMatch,
  type RoleFit
} from '../../shared/personnelTypes.js';

/**
 * Pure matching of the firm's confirmed people to the key positions an RFP asks for (V2): minimum years,
 * minimum degree and similar roles. No guessing: a stated minimum that a person does not meet is a flag, and a
 * position nobody fully meets is reported as a gap.
 */

const DEGREE_RANK: Record<DegreeLevel, number> = { none: 0, diploma: 1, bachelors: 2, masters: 3, phd: 4 };

/** Rank used to compare degrees: higher is a higher degree. */
export function degreeRank(level: DegreeLevel): number {
  return DEGREE_RANK[level];
}

/** Reads the degree level from text such as "MSc Environmental Engineering" or "B.E. Civil". */
export function degreeLevelFromText(text: string | null | undefined): DegreeLevel {
  // "MS Office" and similar software names are not degrees ("ms", "ma", "me", "be" are also degree codes).
  const t = ` ${(text ?? '')
    .toLowerCase()
    .replace(/[.]/g, '')
    .replace(
      /\b(?:ms|ma|me|be|ba|bs)[\s-]+(?:office|excel|word|project|access|outlook|sql|teams|powerpoint|visio|dynamics|windows|dos|paint|publisher)\b/g,
      ' '
    )} `;
  if (/\b(phd|doctorate|doctoral|dphil)\b/.test(t)) return 'phd';
  if (/\b(msc|ms|mphil|ma|mba|me|mtech|mcom|llm|mpa|masters?|post[- ]?graduate)\b/.test(t)) return 'masters';
  if (/\b(bsc|bs|be|beng|ba|bba|btech|bcom|llb|bachelors?|bachelor's|undergraduate|honou?rs)\b/.test(t)) {
    return 'bachelors';
  }
  if (/\b(dae|diploma|associate)\b/.test(t)) return 'diploma';
  return 'none';
}

/** The highest degree level among a person's degrees. */
export function highestDegreeLevel(person: Pick<FirmPerson, 'degrees'>): DegreeLevel {
  let best: DegreeLevel = 'none';
  for (const d of person.degrees) {
    const level = d.level && DEGREE_LEVELS.includes(d.level) ? d.level : degreeLevelFromText(d.title);
    if (DEGREE_RANK[level] > DEGREE_RANK[best]) best = level;
  }
  return best;
}

/** "15+ years", "over 12 years", "8 yrs" -> 15, 12, 8; null when no number is found. */
export function parseYears(text: string | null | undefined): number | null {
  const m = /(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)/i.exec(text ?? '');
  if (!m) return null;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) ? n : null;
}

const GENERIC_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'of',
  'for',
  'in',
  'to',
  'senior',
  'junior',
  'sr',
  'jr',
  'chief',
  'principal',
  'key',
  'expert',
  'specialist',
  'consultant',
  'officer',
  'advisor',
  'adviser'
]);

const SYNONYMS: Record<string, string> = {
  leader: 'lead',
  head: 'lead',
  director: 'lead',
  manager: 'lead',
  management: 'lead',
  engr: 'engineer',
  engineering: 'engineer',
  engineers: 'engineer',
  coordinator: 'coordinat',
  coordination: 'coordinat',
  monitoring: 'monitor',
  evaluation: 'evaluat',
  evaluator: 'evaluat'
};

function roleTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(w => SYNONYMS[w] ?? w)
    .filter(w => !GENERIC_WORDS.has(w));
}

/** How close a role title is to a wanted title: same words, overlapping words, or unrelated. */
export function roleSimilarity(wanted: string, held: string): RoleFit {
  const a = roleTokens(wanted);
  const b = roleTokens(held);
  if (a.length === 0 || b.length === 0) return 'none';
  if (a.join(' ') === b.join(' ')) return 'exact';
  const shared = a.filter(w => b.includes(w)).length;
  const ratio = shared / Math.min(a.length, b.length);
  return shared > 0 && ratio >= 0.5 ? 'similar' : 'none';
}

function bestRoleFit(position: KeyPosition, person: FirmPerson): RoleFit {
  const wanted = [position.title, ...position.similar_roles].filter(t => t.trim());
  const held = person.roles.map(r => r.title).filter(t => t.trim());
  let best: RoleFit = 'none';
  for (const w of wanted) {
    for (const h of held) {
      const fit = roleSimilarity(w, h);
      if (fit === 'exact') return w === position.title ? 'exact' : 'similar';
      if (fit === 'similar') best = 'similar';
    }
  }
  return best;
}

/** Scores one person against one position. */
export function scoreCandidate(position: KeyPosition, person: FirmPerson): PersonCandidate {
  const degree = highestDegreeLevel(person);
  const years = person.total_years;
  const reasons: string[] = [];
  const flags: string[] = [];

  let meetsYears: boolean | null = null;
  if (position.min_years != null) {
    if (years == null) {
      meetsYears = false;
      flags.push(`Years of experience not recorded (needs ${position.min_years})`);
    } else if (years >= position.min_years) {
      meetsYears = true;
      reasons.push(`${years} years (needs ${position.min_years})`);
    } else {
      meetsYears = false;
      flags.push(`${years} years, needs ${position.min_years}`);
    }
  }

  let meetsDegree: boolean | null = null;
  if (position.min_degree && position.min_degree !== 'none') {
    if (DEGREE_RANK[degree] >= DEGREE_RANK[position.min_degree]) {
      meetsDegree = true;
      reasons.push(`Degree level ${degree} (needs ${position.min_degree})`);
    } else {
      meetsDegree = false;
      flags.push(
        degree === 'none'
          ? `No degree recorded (needs ${position.min_degree})`
          : `Degree is ${degree}, needs ${position.min_degree}`
      );
    }
  }

  const roleFit = bestRoleFit(position, person);
  if (roleFit === 'exact') reasons.push('Held this position before');
  else if (roleFit === 'similar') reasons.push('Held a similar position');
  else flags.push('No similar position on record');

  const available = person.availability !== 'unavailable';
  if (person.availability === 'unavailable') flags.push('Marked not available');
  else if (person.availability === 'partly') flags.push('Only partly available');

  let score = 0;
  if (meetsYears === true) score += 35;
  else if (meetsYears === null) score += 20;
  if (meetsDegree === true) score += 25;
  else if (meetsDegree === null) score += 15;
  score += roleFit === 'exact' ? 30 : roleFit === 'similar' ? 18 : 0;
  if (person.availability === 'available') score += 10;
  else if (person.availability === 'partly') score += 4;
  if (years != null && position.min_years != null && years > position.min_years) {
    score += Math.min(5, Math.floor((years - position.min_years) / 5));
  }

  return {
    person_id: person.id,
    full_name: person.full_name,
    company_id: person.company_id,
    score,
    years,
    degree,
    meets_years: meetsYears,
    meets_degree: meetsDegree,
    role_fit: roleFit,
    available,
    reasons,
    flags,
    fully_meets: meetsYears !== false && meetsDegree !== false && roleFit !== 'none' && available
  };
}

/**
 * Ranks the confirmed people for every position and assigns each person to at most one position
 * (hardest position first: the one with the highest minimum years, so scarce experts go where they are needed).
 * Draft (unconfirmed) records are never matched.
 */
export function matchPersonnelToPositions(
  tenderId: string,
  positions: KeyPosition[],
  people: FirmPerson[]
): PersonnelMatchResult {
  const confirmed = people.filter(p => p.confirmed === 1);
  const ranked = positions.map(position => ({
    position,
    candidates: confirmed
      .map(p => scoreCandidate(position, p))
      .sort((a, b) => b.score - a.score || a.full_name.localeCompare(b.full_name))
  }));

  const order = [...ranked].sort((a, b) => (b.position.min_years ?? 0) - (a.position.min_years ?? 0));
  const used = new Set<string>();
  const assignedByPosition = new Map<string, PersonCandidate>();
  for (const entry of order) {
    const pick =
      entry.candidates.find(c => c.fully_meets && !used.has(c.person_id)) ??
      entry.candidates.find(c => c.available && c.role_fit !== 'none' && !used.has(c.person_id));
    if (pick) {
      used.add(pick.person_id);
      assignedByPosition.set(entry.position.id, pick);
    }
  }

  const matches: PositionMatch[] = ranked.map(entry => {
    const assigned = assignedByPosition.get(entry.position.id) ?? null;
    const gaps: string[] = [];
    if (confirmed.length === 0) gaps.push('No confirmed people in the Vault yet');
    else if (!assigned) gaps.push('Nobody confirmed fits this position');
    else if (!assigned.fully_meets) gaps.push(...assigned.flags);
    return { position: entry.position, candidates: entry.candidates.slice(0, 5), assigned, gaps };
  });

  return {
    tender_id: tenderId,
    matches,
    gap_count: matches.filter(m => !m.assigned || !m.assigned.fully_meets).length
  };
}
