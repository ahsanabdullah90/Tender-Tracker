import type {
  CoverageStatus,
  MatrixRow,
  RequirementCategory,
  RequirementEvidence,
  TenderRequirement
} from '../../shared/requirementTypes.js';

/** Works out, on this PC, how well a draft proposal and the Firm Vault answer each RFP requirement (S1). */

export interface DraftSection {
  /** Heading of the section in the draft, such as "Methodology". */
  title: string;
  text: string;
}

export interface CoverageCard {
  id: string;
  card_type: string;
  title: string;
  fields: Record<string, unknown>;
}

export interface CoveragePerson {
  id: string;
  full_name: string;
  role_titles: string[];
  degree_titles: string[];
}

const STOP_WORDS = new Set(
  `the and for with that this shall must should will have has are was were been being from into onto upon such any all each
   per than then them their there these those which who whom what when where while within without under over also not
   may can could would bidder bidders proposal proposals consultant consultants firm firms tender rfp client agency
   provide provided submit submitted include included including required requirement requirements`.split(/\s+/)
);

/** Lower-case word stems of at least three letters, without filler words. */
export function contentWords(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  const out = new Set<string>();
  for (const w of words) {
    if (STOP_WORDS.has(w)) continue;
    out.add(w.length > 5 ? w.replace(/(ing|ed|es|s)$/, '') : w.replace(/s$/, ''));
  }
  return [...out];
}

function overlap(reqWords: string[], hay: Set<string>): number {
  if (reqWords.length === 0) return 0;
  let hit = 0;
  for (const w of reqWords) if (hay.has(w)) hit++;
  return hit / reqWords.length;
}

/** Splits draft markdown into its headed sections. */
export function splitDraftSections(markdown: string): DraftSection[] {
  const sections: DraftSection[] = [];
  let current: DraftSection | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^#{1,4}\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      if (current) sections.push(current);
      current = { title: heading[1].trim(), text: '' };
    } else if (current) {
      current.text += `${line}\n`;
    }
  }
  if (current) sections.push(current);
  return sections.filter(s => s.title && s.text.trim()).slice(0, 300);
}

const TYPE_HINTS: Array<{ rx: RegExp; types: string[]; people?: boolean }> = [
  {
    rx: /\b(registration|registered|ntn|sales tax|secp|pec|pseb|certificate|licen[cs]e|tax|incorporat|blacklist)/i,
    types: ['statutory_proof']
  },
  { rx: /\b(similar|experience|past|assignments?|projects?|references?)\b/i, types: ['project_credential'] },
  {
    rx: /\b(team|key (?:personnel|experts?|staff)|cvs?|experts?|engineers?|specialists?|leader|manager|staffing)\b/i,
    types: ['personnel_cv'],
    people: true
  },
  {
    rx: /\b(methodology|approach|work ?plan|quality|qa|hse|health|safety|gender|corruption|ethic|environment)/i,
    types: ['methodology_block', 'boilerplate_block']
  }
];

function cardWords(card: CoverageCard): Set<string> {
  const parts = [card.title];
  for (const v of Object.values(card.fields ?? {})) if (typeof v === 'string') parts.push(v);
  return new Set(contentWords(parts.join(' ')));
}

/** Verified cards and confirmed people that back one requirement, best first (at most four). */
export function findEvidence(
  req: Pick<TenderRequirement, 'text'>,
  cards: CoverageCard[],
  people: CoveragePerson[]
): RequirementEvidence[] {
  const reqWords = contentWords(req.text);
  const hinted = TYPE_HINTS.filter(h => h.rx.test(req.text));
  const hintedTypes = new Set(hinted.flatMap(h => h.types));
  const scored: Array<{ score: number; ev: RequirementEvidence }> = [];

  for (const card of cards) {
    const typeMatch = hintedTypes.has(card.card_type);
    const words = overlap(reqWords, cardWords(card));
    if (!typeMatch && words < 0.4) continue;
    if (typeMatch && words === 0 && card.card_type !== 'project_credential' && card.card_type !== 'personnel_cv')
      continue;
    scored.push({ score: words + (typeMatch ? 0.25 : 0), ev: { kind: 'card', id: card.id, label: card.title } });
  }

  if (hinted.some(h => h.people)) {
    for (const p of people) {
      const hay = new Set(contentWords([p.full_name, ...p.role_titles, ...p.degree_titles].join(' ')));
      const words = overlap(reqWords, hay);
      scored.push({ score: 0.2 + words, ev: { kind: 'person', id: p.id, label: p.full_name } });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || a.ev.label.localeCompare(b.ev.label))
    .slice(0, 4)
    .map(s => s.ev);
}

/** The best draft section for a requirement and how much of the requirement's wording it carries (0 to 1). */
export function findSection(
  req: Pick<TenderRequirement, 'text'>,
  sections: DraftSection[]
): { section: string | null; score: number } {
  const reqWords = contentWords(req.text);
  let best: { section: string | null; score: number } = { section: null, score: 0 };
  for (const s of sections) {
    const hay = new Set(contentWords(`${s.title} ${s.title} ${s.text}`));
    const score = overlap(reqWords, hay);
    if (score > best.score) best = { section: s.title, score };
  }
  return best;
}

/** Computed status from the best section score and the evidence found. The operator's own status overrides it. */
export function autoStatus(sectionScore: number, evidenceCount: number, category: RequirementCategory): CoverageStatus {
  if (sectionScore >= 0.6) return 'covered';
  if (evidenceCount > 0 && sectionScore >= 0.3) return 'covered';
  // A registration or certificate in the Vault answers an eligibility line without any proposal text.
  if (category === 'eligibility' && evidenceCount > 0) return 'covered';
  if (sectionScore >= 0.3 || evidenceCount > 0) return 'partial';
  return 'missing';
}

export function buildMatrixRows(params: {
  requirements: TenderRequirement[];
  sections: DraftSection[];
  cards: CoverageCard[];
  people: CoveragePerson[];
}): MatrixRow[] {
  return params.requirements.map(req => {
    const { section, score } = findSection(req, params.sections);
    const evidence = findEvidence(req, params.cards, params.people);
    const auto = autoStatus(score, evidence.length, req.category);
    return {
      ...req,
      auto_status: auto,
      status: req.status_override ?? auto,
      section: score >= 0.3 ? section : null,
      evidence
    };
  });
}

export function summarizeMatrix(rows: Array<Pick<MatrixRow, 'status'>>) {
  const summary = { covered: 0, partial: 0, missing: 0, total: rows.length };
  for (const r of rows) summary[r.status]++;
  return summary;
}
