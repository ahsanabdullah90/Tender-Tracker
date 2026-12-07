import { BidBrief } from '../../shared/types.js';

export interface OcrExtractedData {
  referenceNo: string | null;
  organization: string;
  title: string;
  closingDateISO: string | null;
  closingDateFormatted: string;
  estimatedValue: string | null;
  summaryScope: string;
  isCorrigendum: boolean;
  bidBrief?: BidBrief;
  /** Set to 'claude' or 'openai' when Text AI Vision read the document instead of Gemini. */
  visionEngine?: 'claude' | 'openai';
}

/**
 * Resilient JSON parsing and self-healing for model responses:
 * - Strips markdown code blocks (```json ... ```)
 * - Extracts outermost { ... } objects from conversational responses
 * - Repairs trailing commas before closing braces
 * - Enforces typed fallback guarantees for all fields
 */
function normalizeBidBrief(input: unknown): BidBrief | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const arr = (v: unknown): string[] =>
    Array.isArray(v)
      ? v
          .map(x => (typeof x === 'string' ? x.trim() : ''))
          .filter(Boolean)
          .slice(0, 8)
      : [];

  const bidSecurityAmount = str(raw.bidSecurityAmount);
  const tenderFee = str(raw.tenderFee);
  const requiredRegistrations = arr(raw.requiredRegistrations);
  const requiredExperience = str(raw.requiredExperience);
  const deliverablesSummary = arr(raw.deliverablesSummary);
  const bidMethod = str(raw.bidMethod);

  if (
    !bidSecurityAmount &&
    !tenderFee &&
    requiredRegistrations.length === 0 &&
    !requiredExperience &&
    deliverablesSummary.length === 0 &&
    !bidMethod
  ) {
    return undefined;
  }

  return {
    bidSecurityAmount,
    tenderFee,
    requiredRegistrations,
    requiredExperience,
    deliverablesSummary,
    bidMethod
  };
}

export function parseAiJsonObject<T = Record<string, unknown>>(raw: string | null | undefined): T | null {
  if (!raw || typeof raw !== 'string') return null;

  let cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    try {
      const repaired = cleaned.replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(repaired) as T;
    } catch {
      return null;
    }
  }
}

export function parseAndRepairTenderJson(
  raw: string | null | undefined,
  defaults?: { title?: string; organization?: string }
): OcrExtractedData | null {
  const parsed = parseAiJsonObject<Record<string, unknown>>(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    if (raw && typeof raw === 'string') {
      console.warn('[Gemini] JSON parsing failed after repair attempt');
    }
    return null;
  }

  const bidBrief = normalizeBidBrief(parsed.bidBrief);

  const result: OcrExtractedData = {
    referenceNo: parsed.referenceNo ? String(parsed.referenceNo).trim() : null,
    organization: parsed.organization ? String(parsed.organization).trim() : defaults?.organization || 'Not Specified',
    title: parsed.title ? String(parsed.title).trim() : defaults?.title || 'Tender Notice',
    closingDateISO: parsed.closingDateISO ? String(parsed.closingDateISO).trim() : null,
    closingDateFormatted: parsed.closingDateFormatted ? String(parsed.closingDateFormatted).trim() : 'Not Available',
    estimatedValue: parsed.estimatedValue ? String(parsed.estimatedValue).trim() : null,
    summaryScope: parsed.summaryScope
      ? String(parsed.summaryScope).trim()
      : '• Detailed scope is not stated in the notice.',
    isCorrigendum:
      parsed.isCorrigendum === true ||
      (typeof parsed.isCorrigendum === 'string' && parsed.isCorrigendum.trim().toLowerCase() === 'true')
  };
  if (bidBrief) result.bidBrief = bidBrief;
  return result;
}
