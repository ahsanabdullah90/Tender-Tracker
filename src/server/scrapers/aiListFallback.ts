import crypto from 'crypto';
import type { RawScrapedItem } from './parserHelpers.js';
import { extractTenderListFromHtmlWithAI } from '../services/ocrService.js';

/**
 * Zero-item AI list fallback with a per-portal cache (SCR-4). The AI reads a page whose selectors
 * found nothing; the result is reused while the page is unchanged, and a changed page costs at most
 * one AI call per portal per cooldown window (the last result is reused in between).
 */
export const AI_LIST_FALLBACK_COOLDOWN_MS = 6 * 60 * 60 * 1000;

interface CachedFallback {
  hash: string;
  at: number;
  items: RawScrapedItem[];
}

const fallbackCache = new Map<string, CachedFallback>();

export async function extractListWithAiFallback(params: {
  portalId: string;
  compactedHtml: string;
  portalName: string;
  baseUrl: string;
  tendersUrl: string;
  now?: number;
}): Promise<RawScrapedItem[]> {
  const now = params.now ?? Date.now();
  const hash = crypto.createHash('sha256').update(params.compactedHtml).digest('hex');
  const cached = fallbackCache.get(params.portalId);
  if (cached && (cached.hash === hash || now - cached.at < AI_LIST_FALLBACK_COOLDOWN_MS)) {
    return cached.items;
  }
  const items = await extractTenderListFromHtmlWithAI({
    compactedHtml: params.compactedHtml,
    portalName: params.portalName,
    baseUrl: params.baseUrl,
    tendersUrl: params.tendersUrl
  });
  fallbackCache.set(params.portalId, { hash, at: now, items });
  return items;
}

/** Test hook: forget every cached fallback result. */
export function clearAiListFallbackCache(): void {
  fallbackCache.clear();
}
