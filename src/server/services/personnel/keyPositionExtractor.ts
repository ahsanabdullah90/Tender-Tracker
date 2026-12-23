import {
  getCompanyById,
  getTenderBidTeam,
  getTenderById,
  getTenderExtractedText,
  getTenderKeyPositions,
  listKnowledgeCards,
  saveTenderKeyPositions
} from '../../db/index.js';
import type { CompanyProfile } from '../../../shared/types.js';
import type { KeyPosition, TenderKeyPositions } from '../../../shared/personnelTypes.js';
import { cleanKeyPositions } from '../../db/repositories/tenderKeyPositionsRepo.js';
import { tryStartAiTextCall } from '../ingestBudget.js';
import { parseAiJsonValue } from '../ocrResponseParser.js';
import { buildSharedBidContextPrefix, FIRM_BID_SYSTEM_PROMPT } from '../proposal/proposalPromptContext.js';
import { callTextAiCompletionDetailed } from '../textAiClient.js';

const TASK_PROMPT = `=== TASK: KEY POSITIONS ===
List every key professional position the RFP asks bidders to propose (team leader, project manager, subject experts, etc.).
Use only what the RFP says. Do NOT invent positions or minimums. If a minimum is not stated, use null.

Return strictly valid JSON: {"positions":[{
  "title": "position name as the RFP writes it",
  "min_years": number or null (minimum years of experience),
  "min_degree": "diploma" | "bachelors" | "masters" | "phd" | null (lowest degree accepted),
  "field": "field of study if named, else empty string",
  "similar_roles": ["other titles that count as the same kind of work, only if the RFP says so"]
}]}`;

/** Reads the position list out of the model's JSON answer; anything unusable gives an empty list. */
export function parseKeyPositionsJson(raw: string | null | undefined): KeyPosition[] {
  const parsed = parseAiJsonValue<unknown>(raw ?? '');
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { positions?: unknown }).positions)
      ? (parsed as { positions: unknown[] }).positions
      : [];
  return cleanKeyPositions(list);
}

/**
 * Reads the RFP's key positions with the firm-private AI (Claude only) and saves them for the tender, replacing an
 * earlier AI list but never a list the operator edited by hand unless `force` is set. Returns null when the tender
 * is unknown, the AI is off or over budget, or the RFP text is missing.
 */
export async function extractTenderKeyPositions(
  tenderId: string,
  options: { force?: boolean } = {}
): Promise<TenderKeyPositions | null> {
  const tender = getTenderById(tenderId);
  if (!tender) return null;
  const existing = getTenderKeyPositions(tenderId);
  if (existing?.source === 'manual' && existing.positions.length > 0 && !options.force) return existing;

  const rfpText = getTenderExtractedText(tenderId);
  if (!rfpText || !rfpText.trim()) return null;
  if (!tryStartAiTextCall('gap_analysis')) return null;

  const team = getTenderBidTeam(tenderId);
  const companyIds = team.map(m => m.company_id);
  const companies = companyIds.map(id => getCompanyById(id)).filter((c): c is CompanyProfile => Boolean(c));
  const verifiedCards = companyIds.length > 0 ? listKnowledgeCards({ companyIds, verifiedOnly: true }) : [];

  const res = await callTextAiCompletionDetailed({
    // Same shared system prompt and bid context as the gap analysis, so the cached prefix is reused (AI-5).
    systemPrompt: FIRM_BID_SYSTEM_PROMPT,
    cachePrefix: buildSharedBidContextPrefix({
      tender,
      extractedText: rfpText,
      companies,
      verifiedCards,
      maxRfpChars: 48_000
    }),
    userPrompt: TASK_PROMPT,
    jsonMode: true,
    temperature: 0.1,
    privacyClass: 'firm_private',
    toolId: 'gap_analysis'
  });
  if (!res) return null;
  const positions = parseKeyPositionsJson(res.text);
  if (positions.length === 0) return null;
  return saveTenderKeyPositions(tenderId, positions, 'ai');
}
