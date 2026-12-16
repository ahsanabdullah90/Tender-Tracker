import type {
  EligibilityClauseKind,
  RfpEligibilityClause,
  RfpEligibilityRules,
  RfpJvRules
} from '../../shared/eligibility.js';

/** Reads rupee amounts such as `PKR 200 million`, `Rs. 45M`, `1.5 billion`, `2 crore`, `150,000,000`. */
export function parseAmountPkr(input: unknown): number | null {
  if (typeof input === 'number') return Number.isFinite(input) && input > 0 ? Math.round(input) : null;
  if (typeof input !== 'string') return null;
  const text = input.toLowerCase().replace(/,/g, '');
  const match = /(\d+(?:\.\d+)?)\s*(billion|bn|b\b|crore|cr\b|million|mn|m\b|lakh|lac|thousand|k\b)?/.exec(text);
  if (!match) return null;
  const unit = match[2] ?? '';
  const factor = /^(billion|bn|b)$/.test(unit)
    ? 1e9
    : /^(crore|cr)$/.test(unit)
      ? 1e7
      : /^(million|mn|m)$/.test(unit)
        ? 1e6
        : /^(lakh|lac)$/.test(unit)
          ? 1e5
          : /^(thousand|k)$/.test(unit)
            ? 1e3
            : 1;
  const value = Number(match[1]) * factor;
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

/** PEC contractor categories ranked from the highest (`C-A` = 0) down to `C-6` (6). Null when none is named. */
export function pecCategoryRank(text: string | null | undefined): number | null {
  if (!text) return null;
  let best: number | null = null;
  for (const m of text.matchAll(/\bC[\s-]?(A|[1-6])\b/gi)) {
    const rank = m[1].toUpperCase() === 'A' ? 0 : Number(m[1]);
    if (best === null || rank < best) best = rank;
  }
  return best;
}

export function pecCategoryLabel(rank: number): string {
  return rank === 0 ? 'C-A' : `C-${rank}`;
}

/** `p.18` from a citation such as `[File.pdf p.18]`, as the short ` — RFP p. 18` suffix used in notes. */
export function citationSuffix(citation: string | null | undefined): string {
  const page = citation ? /p\.\s*(\d+)/i.exec(citation) : null;
  return page ? ` — RFP p. ${page[1]}` : '';
}

const ELIGIBILITY_KEYWORDS =
  /(turnover|pakistan engineering council|\bPEC\b|registration|registered|\bNTN\b|sales tax|\bSECP\b|eligib|qualif|joint venture|consortium|\bJV\b|bid security|earnest|similar (?:project|work|assignment|contract)|experience|local office|branch office|blacklist|financial standing|audited)/gi;

/**
 * Keeps the pages of a page-tagged corpus (`[file p.N]` blocks) that talk about eligibility, best first until
 * `maxChars`, back in document order. Cheap to send, and it keeps the page tag of every clause.
 */
export function selectEligibilityText(corpus: string, maxChars: number = 40_000): string {
  const blocks = corpus.split('\n\n').reduce<string[]>((acc, block) => {
    if (/^\[[^\]\n]+\]\n/.test(block) || acc.length === 0) acc.push(block);
    else acc[acc.length - 1] += `\n\n${block}`;
    return acc;
  }, []);
  const scored = blocks
    .map((text, index) => ({ text, index, score: (text.match(ELIGIBILITY_KEYWORDS) ?? []).length }))
    .filter(b => b.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const kept: typeof scored = [];
  let used = 0;
  for (const block of scored) {
    const room = maxChars - used;
    if (room < 200) break;
    const text = block.text.length > room ? block.text.slice(0, room) : block.text;
    kept.push({ ...block, text });
    used += text.length + 2;
  }
  return kept
    .sort((a, b) => a.index - b.index)
    .map(b => b.text)
    .join('\n\n');
}

const CLAUSE_KINDS = new Set<EligibilityClauseKind>([
  'registration',
  'pec_category',
  'turnover',
  'similar_projects',
  'bid_security',
  'jv_rules',
  'local_office',
  'other'
]);

function textOrNull(value: unknown, max = 300): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function wholeNumberOrNull(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** Cleans the AI's JSON answer into rules; null when it is not usable at all. */
export function normalizeRfpRules(raw: unknown): RfpEligibilityRules | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { clauses?: unknown; jv?: unknown };
  const rawClauses = Array.isArray(obj.clauses) ? obj.clauses : [];
  const clauses: RfpEligibilityClause[] = [];
  for (const item of rawClauses.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const kind = String(c.kind ?? '').toLowerCase() as EligibilityClauseKind;
    const requirement = textOrNull(c.requirement);
    if (!requirement) continue;
    clauses.push({
      kind: CLAUSE_KINDS.has(kind) ? kind : 'other',
      requirement,
      value: textOrNull(c.value, 120),
      amountPkr: parseAmountPkr(c.amount_pkr ?? c.amountPkr),
      count: wholeNumberOrNull(c.count),
      minProjectValuePkr: parseAmountPkr(c.min_project_value_pkr ?? c.minProjectValuePkr),
      citation: textOrNull(c.citation, 200)
    });
  }
  const jvRaw = (obj.jv && typeof obj.jv === 'object' ? obj.jv : {}) as Record<string, unknown>;
  const jv: RfpJvRules = {
    allowed: typeof jvRaw.allowed === 'boolean' ? jvRaw.allowed : null,
    maxPartners: wholeNumberOrNull(jvRaw.max_partners ?? jvRaw.maxPartners),
    leadSharePct: wholeNumberOrNull(jvRaw.lead_share_pct ?? jvRaw.leadSharePct),
    citation: textOrNull(jvRaw.citation, 200)
  };
  return { clauses, jv };
}
