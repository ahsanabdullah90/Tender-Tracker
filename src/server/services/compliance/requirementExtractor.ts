import {
  cleanRequirementInputs,
  getTenderById,
  getTenderRequirementRun,
  listTenderRequirements,
  replaceTenderRequirements
} from '../../db/index.js';
import {
  isRequirementAnswer,
  planRequirementReading,
  requirementsFromAiJson
} from '../../domain/requirementParsing.js';
import type { TenderRequirement } from '../../../shared/requirementTypes.js';
import { tryStartAiTextCall } from '../ingestBudget.js';
import { parseAiJsonValue } from '../ocrResponseParser.js';
import { callTextAiCompletionDetailed } from '../textAiClient.js';
import { ensureTenderChatCorpus } from '../tenderChatCorpus.js';

const SYSTEM_PROMPT =
  'You read a Pakistani public tender (RFP) and list what bidders must meet and how proposals are scored. Use only the text given and never invent a requirement. Return strict JSON only.';

const TASK_PROMPT = `=== TASK: COMPLIANCE REQUIREMENTS ===
List every requirement a bidder must meet and every evaluation criterion in the RFP text below. Use only the text. Do NOT invent
requirements. Each page of the text starts with a tag such as [File.pdf p.18]; copy the tag of the page a line comes from into "citation".
Keep each "text" to one short sentence in the RFP's words. One line per requirement; do not merge or repeat lines.

Return strictly valid JSON: {"requirements":[{
  "text": "the requirement or criterion",
  "kind": "requirement" | "criterion" (criterion = an evaluation or marking line),
  "category": "eligibility" | "technical" | "financial" | "submission" | "other",
  "mandatory": true or false (false only when the RFP says optional or desirable),
  "points": marks for the criterion as a number, or null,
  "scoring": "counted" | "judged" | null (criteria only: counted = the marks follow from facts such as years, contracts, turnover, staff or certificates; judged = they depend on how well the proposal is written),
  "bands": [{"from": number or null, "to": number or null, "points": number}] (only when the RFP sets marks by ranges such as "5 to 10 years = 3 marks"; add "from_excluded": true for "over" or "more than" and "to_excluded": true for "under" or "less than"),
  "bands_unit": "years" | "PKR" | "USD" | "contracts" | "projects" | "staff" | "students" | "sittings" | "certificates" | "percent" | null (what the ranges or items count),
  "per_item_marks": number or null and "per_item_cap": number or null (for "2 marks per contract, up to 10"),
  "citation": "the page tag"
}]}
Leave out "scoring", "bands", "bands_unit", "per_item_marks" and "per_item_cap" when a line has none.
Write band numbers in full (PKR 50 million is 50000000, 2 crore is 20000000) and never fill a gap between bands.
Use "eligibility" for registrations, turnover, similar experience and joint venture rules, "technical" for the approach, team and
work plan, "financial" for pricing, taxes and bid security, and "submission" for format, copies, envelopes, signatures, validity and
deadlines. Return {"requirements":[]} when the text has none.`;

export class RequirementError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'NO_TEXT' | 'AI_UNAVAILABLE',
    message: string
  ) {
    super(message);
  }
}

/**
 * Reads the RFP's requirements and evaluation criteria with the firm-private AI (Claude) and saves them for the
 * tender. The reading is cached against the document set: the same documents are never read twice unless `force` is
 * set, and a reading that skipped or lost a part is never cached as complete (S1-1), so the next click tries again.
 * A status or note the operator already set survives a re-read, and lines the operator added by hand stay.
 */
export async function extractTenderRequirements(
  tenderId: string,
  options: { force?: boolean } = {}
): Promise<TenderRequirement[]> {
  const tender = getTenderById(tenderId);
  if (!tender) throw new RequirementError('NOT_FOUND', 'Tender not found');

  const corpus = await ensureTenderChatCorpus(tender.id, tender.cached_dossiers ?? [], tender);
  if (!corpus || !corpus.text.trim()) {
    throw new RequirementError('NO_TEXT', 'This tender has no readable document text yet. Fetch its documents first.');
  }
  const run = getTenderRequirementRun(tender.id);
  const existing = listTenderRequirements(tender.id);
  if (!options.force && run?.complete && run.fingerprint === corpus.fingerprint && existing.some(r => r.source)) {
    return existing;
  }

  const plan = planRequirementReading(corpus.text);
  if (plan.batches.length === 0) {
    throw new RequirementError('NO_TEXT', 'The documents have no requirement wording to read.');
  }

  const collected: unknown[] = [];
  let model = '';
  let partsRead = 0;
  let pagesRead = 0;
  for (const batch of plan.batches) {
    if (!tryStartAiTextCall('gap_analysis')) {
      if (partsRead === 0) {
        throw new RequirementError('AI_UNAVAILABLE', 'Claude is off, not connected, or over its budget for today.');
      }
      break;
    }
    const res = await callTextAiCompletionDetailed({
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: `Tender: ${tender.title}\nProcuring agency: ${tender.organization ?? 'unknown'}\n\n${TASK_PROMPT}\n\nTEXT:\n${batch.text}`,
      jsonMode: true,
      temperature: 0,
      maxTokens: 8000,
      privacyClass: 'firm_private',
      toolId: 'gap_analysis'
    });
    if (!res) continue;
    // A cut-off answer cannot be read: its part is not counted, so the reading is not cached as complete (F-2).
    const answer = parseAiJsonValue<unknown>(res.text);
    if (!isRequirementAnswer(answer)) continue;
    model = res.model;
    partsRead++;
    pagesRead += batch.pages;
    collected.push(...requirementsFromAiJson(answer));
  }

  const items = cleanRequirementInputs(collected);
  if (items.length === 0) {
    throw new RequirementError('AI_UNAVAILABLE', 'The AI could not read any requirements. Try again in a minute.');
  }
  return replaceTenderRequirements(tender.id, items, {
    fingerprint: corpus.fingerprint,
    model: model || 'unknown',
    complete: partsRead === plan.batches.length,
    parts_read: partsRead,
    parts_total: plan.batches.length,
    pages_read: pagesRead,
    pages_total: plan.pagesTotal
  });
}
