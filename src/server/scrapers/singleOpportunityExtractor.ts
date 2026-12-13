import * as cheerio from 'cheerio';
import { validateExternalHttpUrl } from '../services/urlSafety.js';
import { fetchHtmlSmart } from './crawlerDeps.js';
import { summarizeTenderTextWithAI, hasTextAiEngine } from '../services/ocrService.js';
import { tryConsumeDailyAiText } from '../services/ingestBudget.js';
import {
  findSubmissionDeadlines,
  findReferenceNumber,
  findEstimatedValue
} from '../services/documentFieldExtractor.js';
import { normalizeExtractedDate, formatClosingDate } from '../domain/dateParser.js';
import { isDirectDocumentUrl } from '../../shared/documentUtils.js';
import type { BidBrief } from '../../shared/types.js';
import { asErrorLike } from '../../shared/errors.js';

interface ExtractedUrlOpportunity {
  title: string;
  organization: string;
  referenceNo: string | null;
  closingDate: string | null;
  closingDateFormatted: string;
  estimatedValue: string | null;
  summaryScope: string;
  directUrl: string;
  portalName: string;
  isCorrigendum: boolean;
  bidBrief?: BidBrief;
  attachmentUrls: string[];
  aiUsed: boolean;
}

export type ExtractUrlResult =
  { ok: true; extracted: ExtractedUrlOpportunity } | { ok: false; status: number; error: string };

const NOT_FOUND_INDICATORS =
  /\b(?:404\s*(?:error|not\s*found)|page\s+(?:not|cannot\s+be)\s+found|tender\s+(?:not\s+found|has\s+been\s+removed)|this\s+page\s+does\s+not\s+exist|no\s+longer\s+available)\b/i;

export interface ExtractUrlDeps {
  fetchHtml?: (url: string) => Promise<{ html: string; finalUrl?: string }>;
}

/**
 * Sentinel Feature A: Single-Opportunity "Paste Link" Extractor.
 * Validates external URL (SSRF check), fetches HTML, strips boilerplate,
 * rejects 404/Not-Found pages, and extracts structured tender fields via
 * DeepSeek/Gemini + deterministic date/reference fallbacks.
 */
export async function extractSingleOpportunityFromUrl(
  rawUrl: string,
  deps: ExtractUrlDeps = {}
): Promise<ExtractUrlResult> {
  const safety = validateExternalHttpUrl(rawUrl);
  if (!safety.valid) {
    return { ok: false, status: 400, error: safety.reason || 'Invalid or disallowed URL' };
  }
  const safeUrl = safety.url.toString();

  let html = '';
  let finalUrl = safeUrl;
  try {
    if (deps.fetchHtml) {
      const res = await deps.fetchHtml(safeUrl);
      html = res.html;
      if (res.finalUrl) finalUrl = res.finalUrl;
    } else {
      const res = await fetchHtmlSmart(safeUrl, undefined, undefined, undefined, redirectUrl => {
        const check = validateExternalHttpUrl(redirectUrl);
        if (!check.valid) {
          throw new Error(check.reason || 'Redirect to disallowed URL');
        }
      });
      html = res.html;
      if (res.finalUrl) finalUrl = res.finalUrl;
    }
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    return {
      ok: false,
      status: 422,
      error: `Could not fetch URL: ${err?.message || 'Network or timeout error'}`
    };
  }

  if (!html || html.trim().length < 80) {
    return { ok: false, status: 422, error: 'Target page returned empty or unreadable content.' };
  }

  const $ = cheerio.load(html);
  const pageTitle = $('title').first().text().replace(/\s+/g, ' ').trim();
  const h1Text = $('h1').first().text().replace(/\s+/g, ' ').trim();

  // Discover downloadable document links before stripping navigation
  const attachmentSet = new Set<string>();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    try {
      const abs = href.startsWith('http') ? href : new URL(href, finalUrl).toString();
      if (isDirectDocumentUrl(abs) && validateExternalHttpUrl(abs).valid) {
        attachmentSet.add(abs);
      }
    } catch {
      // Ignore malformed href
    }
  });
  const attachmentUrls = Array.from(attachmentSet).slice(0, 8);

  // Strip boilerplate tags
  $('script, style, noscript, svg, iframe, nav, footer, header, aside, form').remove();
  const bodyText = ($('body').text() || $.root().text())
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();

  if (bodyText.length < 60 || (bodyText.length < 1500 && NOT_FOUND_INDICATORS.test(bodyText))) {
    return {
      ok: false,
      status: 422,
      error: 'Target page appears to be a 404 Not Found or removed listing.'
    };
  }

  let hostname = 'External Link';
  try {
    hostname = new URL(finalUrl).hostname.replace(/^www\./i, '');
  } catch {
    // Keep fallback
  }

  const fallbackTitle = h1Text || pageTitle || `Opportunity from ${hostname}`;
  const anchoredDeadlines = findSubmissionDeadlines(bodyText);
  const localDeadline = anchoredDeadlines.length ? anchoredDeadlines[anchoredDeadlines.length - 1] : null;
  const localRef = findReferenceNumber(bodyText);
  const localEst = findEstimatedValue(bodyText);

  let aiData = null;
  let aiUsed = false;
  if (hasTextAiEngine() && tryConsumeDailyAiText()) {
    aiData = await summarizeTenderTextWithAI({
      title: fallbackTitle,
      organization: hostname,
      rawText: bodyText.slice(0, 15_000),
      privacyClass: 'public_tender'
    });
    aiUsed = Boolean(aiData);
  }

  const resolvedDeadline = normalizeExtractedDate(aiData?.closingDateISO) || localDeadline || null;

  return {
    ok: true,
    extracted: {
      title: (aiData?.title && aiData.title.length > 4 ? aiData.title : fallbackTitle).slice(0, 300),
      organization: (aiData?.organization && aiData.organization !== hostname ? aiData.organization : hostname).slice(
        0,
        200
      ),
      referenceNo: aiData?.referenceNo || localRef || null,
      closingDate: resolvedDeadline,
      closingDateFormatted: resolvedDeadline ? formatClosingDate(resolvedDeadline) : 'Not Available',
      estimatedValue: aiData?.estimatedValue || localEst || null,
      summaryScope: aiData?.summaryScope || bodyText.slice(0, 600),
      directUrl: finalUrl,
      portalName: hostname,
      isCorrigendum: Boolean(aiData?.isCorrigendum),
      ...(aiData?.bidBrief ? { bidBrief: aiData.bidBrief } : {}),
      attachmentUrls,
      aiUsed
    }
  };
}
