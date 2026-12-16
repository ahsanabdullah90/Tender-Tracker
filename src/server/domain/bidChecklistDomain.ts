import type {
  ChecklistSummary,
  MilestoneKind,
  TenderChecklistItem,
  TenderMilestone
} from '../../shared/bidControlTypes.js';
import { normalizeExtractedDate } from './dateParser.js';

/** Summarizes checklist counts; `na` items are excluded from readiness denominator on cards. */
export function summarizeChecklist(items: readonly TenderChecklistItem[]): ChecklistSummary {
  let ready = 0;
  let inProgress = 0;
  let needed = 0;
  let na = 0;
  for (const item of items) {
    if (item.status === 'ready') ready++;
    else if (item.status === 'in_progress') inProgress++;
    else if (item.status === 'na') na++;
    else needed++;
  }
  return { total: items.length, ready, inProgress, needed, na };
}

function normalizeToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function compactCode(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const DELIVERABLE_SYNONYMS: ReadonlyArray<{ pattern: RegExp; keywords: string[] }> = [
  {
    pattern: /\b(cdr|bid[\s_-]*security|earnest[\s_-]*money|bank[\s_-]*guarantee)\b/i,
    keywords: ['cdr', 'bid security', 'earnest money', 'bank guarantee']
  },
  { pattern: /\b(tender[\s_-]*fee|challan|pay[\s_-]*order)\b/i, keywords: ['tender fee', 'challan', 'pay order'] },
  { pattern: /\bboq\b|\bbill of quantities\b/i, keywords: ['boq', 'bill of quantities', 'price schedule'] },
  {
    pattern: /\baffidavit\b|\bundertaking\b|\bnon[\s_-]*blacklisting\b/i,
    keywords: ['affidavit', 'undertaking', 'blacklisting']
  },
  { pattern: /\bpower[\s_-]*of[\s_-]*attorney\b|\bpoa\b/i, keywords: ['power of attorney', 'poa', 'authorization'] },
  {
    pattern: /\bntn\b|\bstrn\b|\btax\b|\bpra\b|\bsrb\b|\bkpra\b/i,
    keywords: ['ntn', 'strn', 'tax', 'pra', 'srb', 'kpra']
  },
  { pattern: /\bpec\b/i, keywords: ['pec'] }
];

/**
 * Matches OneDrive bid folder filenames (e.g. `TECH-1 Company Profile.docx`, `CDR_BidSecurity.pdf`)
 * against a checklist item's `source_ref` and `title`.
 */
export function matchDeliverableToChecklistItem(
  filenames: readonly string[],
  title: string,
  sourceRef?: string | null
): string | null {
  if (filenames.length === 0) return null;
  const compactRef = sourceRef ? compactCode(sourceRef) : '';
  const normTitle = normalizeToken(title);
  const titleWords = normTitle.split(' ').filter(w => w.length >= 3);

  // 1. Exact form-code match (e.g. TECH-1, FIN-1, BOQ)
  if (compactRef.length >= 3) {
    for (const file of filenames) {
      if (compactCode(file).includes(compactRef)) return file;
    }
  }

  // 2. Domain synonym match (CDR, Affidavit, BOQ, Tender Fee, PEC, NTN)
  const combinedTarget = `${sourceRef ?? ''} ${title}`;
  for (const syn of DELIVERABLE_SYNONYMS) {
    if (!syn.pattern.test(combinedTarget)) continue;
    for (const file of filenames) {
      const lowerFile = file.toLowerCase();
      if (syn.pattern.test(lowerFile) || syn.keywords.some(k => lowerFile.includes(k))) {
        return file;
      }
    }
  }

  // 3. Multi-word title overlap (>= 2 significant words)
  if (titleWords.length >= 2) {
    for (const file of filenames) {
      const fileNorm = normalizeToken(file.replace(/\.[^.]+$/, ''));
      const hits = titleWords.filter(w => fileNorm.includes(w));
      if (hits.length >= Math.min(2, titleWords.length)) return file;
    }
  }

  return null;
}

export interface ExtractedMilestoneCandidate {
  kind: MilestoneKind;
  title: string;
  due_at: string;
  location_or_note?: string;
}

const MILESTONE_PATTERNS: ReadonlyArray<{
  kind: MilestoneKind;
  title: string;
  regex: RegExp;
}> = [
  {
    kind: 'pre_bid_meeting',
    title: 'Pre-bid meeting',
    regex: /pre[\s-]*bid\s*(?:meeting|conference)?[^.\n]{0,40}?(?:on|at|:|-)\s*([A-Za-z0-9,:/\-\s]{6,40})/gi
  },
  {
    kind: 'clarification_deadline',
    title: 'Clarification deadline',
    regex:
      /(?:clarification|queries?)\s*(?:deadline|last date|due)?[^.\n]{0,35}?(?:on|by|:|-)\s*([A-Za-z0-9,:/\-\s]{6,40})/gi
  },
  {
    kind: 'bid_security_due',
    title: 'Bid security / CDR due',
    regex: /(?:bid\s*security|cdr|earnest\s*money)[^.\n]{0,35}?(?:due|before|by|on|:)\s*([A-Za-z0-9,:/\-\s]{6,40})/gi
  },
  {
    kind: 'bid_opening',
    title: 'Bid opening',
    regex:
      /(?:bid|tender)\s*opening(?:\s*date(?:\s*&?\s*time)?)?[^.\n]{0,30}?(?:on|at|:|-)\s*([A-Za-z0-9,:/\-\s]{6,40})/gi
  }
];

/** Extracts intermediate bid milestones from summary, listing, or corrigendum text. */
export function parseMilestoneDatesFromText(text: string): ExtractedMilestoneCandidate[] {
  if (!text || !text.trim()) return [];
  const results: ExtractedMilestoneCandidate[] = [];
  const seenKinds = new Set<MilestoneKind>();

  for (const spec of MILESTONE_PATTERNS) {
    spec.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = spec.regex.exec(text)) !== null) {
      const rawDate = match[1]?.trim();
      if (!rawDate) continue;
      const iso = normalizeExtractedDate(rawDate);
      if (!iso) continue;
      if (!seenKinds.has(spec.kind)) {
        seenKinds.add(spec.kind);
        results.push({
          kind: spec.kind,
          title: spec.title,
          due_at: iso,
          location_or_note: match[0].trim().slice(0, 140)
        });
      }
      break;
    }
  }
  return results;
}

export function sortMilestonesByDue(milestones: readonly TenderMilestone[]): TenderMilestone[] {
  return [...milestones].sort((a, b) => a.due_at.localeCompare(b.due_at));
}

const NO_PAYMENT_WORDS = /^(?:not\s*(?:mentioned|specified|required|applicable)|none|nil|n\/a|na)$/i;
const FREE_WORDS = /^free(?:\s+of\s+charge)?$/i;

/**
 * True when a Summary value says there is nothing to pay ("None", "N/A", "Not required", and for the tender fee
 * also "Free"), optionally followed by a full stop or a bracketed note. The whole value must say it: "PKR 5,000,
 * free download on EPADS" still has an amount to pay (F-10).
 */
export function saysNoPayment(value: string, opts: { allowFree?: boolean } = {}): boolean {
  const core = value
    .trim()
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/[\s.,;:]+$/, '')
    .trim();
  return NO_PAYMENT_WORDS.test(core) || Boolean(opts.allowFree && FREE_WORDS.test(core));
}
