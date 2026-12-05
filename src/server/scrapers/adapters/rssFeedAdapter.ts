import * as cheerio from 'cheerio';
import type { PortalDefinition } from '../../domain/portalList.js';
import { extractDatesFromText, parseDateString } from '../../domain/dateParser.js';
import { validateExternalHttpUrl } from '../../services/urlSafety.js';
import {
  cleanHtmlText,
  extractRefFromText,
  isNonBidEvaluationOrPlanTitle,
  resolvePortalUrl,
  type RawScrapedItem
} from '../parserHelpers.js';

function stripHtmlMarkup(raw: string): string {
  if (!raw) return '';
  if (!/[<>]/.test(raw)) return cleanHtmlText(raw);
  const $ = cheerio.load(`<div>${raw}</div>`);
  return cleanHtmlText($('div').text());
}

/**
 * Unwraps Google Alerts / Google redirect URLs (`https://www.google.com/url?...&url=<target>`)
 * and validates that the resolved URL is a safe external HTTP(S) target.
 */
export function unwrapFeedLink(rawHref: string, portal: PortalDefinition): string {
  const trimmed = (rawHref || '').trim();
  if (!trimmed) return portal.tendersUrl;

  let candidate = trimmed;
  try {
    const parsed = new URL(trimmed, portal.baseUrl);
    if (/^(?:www\.)?google\.[a-z.]+$/i.test(parsed.hostname) && parsed.pathname === '/url') {
      const realTarget = parsed.searchParams.get('url') || parsed.searchParams.get('q');
      if (realTarget) candidate = realTarget;
    }
  } catch {
    candidate = trimmed;
  }

  const resolved = resolvePortalUrl(candidate, portal);
  const verdict = validateExternalHttpUrl(resolved);
  return verdict.valid ? verdict.url.toString() : portal.tendersUrl;
}

function parseIsoOrPubDate(raw: string | undefined): string | undefined {
  const text = (raw || '').trim();
  if (!text) return undefined;
  const ms = Date.parse(text);
  if (Number.isFinite(ms)) return new Date(ms).toISOString();
  return parseDateString(text) || undefined;
}

function organizationFromUrlOrFeed(targetUrl: string, authorText: string, portal: PortalDefinition): string {
  const cleanAuthor = stripHtmlMarkup(authorText);
  if (cleanAuthor && !/google\s+alerts?/i.test(cleanAuthor)) {
    return cleanAuthor.slice(0, 120);
  }
  try {
    const host = new URL(targetUrl).hostname.replace(/^www\./i, '');
    if (host && !/google\./i.test(host)) {
      return host;
    }
  } catch {
    // Fallback to portal name
  }
  return portal.name;
}

function collectFeedDocumentUrls(rawHtml: string, directUrl: string, portal: PortalDefinition): string[] {
  const found = new Set<string>();
  if (/\.(?:pdf|docx?|xlsx?)(?:[?#].*)?$/i.test(directUrl)) {
    found.add(directUrl);
  }
  if (rawHtml && /href\s*=/i.test(rawHtml)) {
    const $frag = cheerio.load(rawHtml);
    $frag('a[href]').each((_, el) => {
      const href = $frag(el).attr('href');
      if (!href) return;
      const unwrapped = unwrapFeedLink(href, portal);
      if (/\.(?:pdf|docx?|xlsx?)(?:[?#].*)?$/i.test(unwrapped)) {
        found.add(unwrapped);
      }
    });
  }
  return Array.from(found);
}

/**
 * Returns true when `body` is an Atom or RSS 2.0 / RDF XML feed (including Google Alerts Atom feeds).
 */
export function isRssOrAtomFeed(body: string, portal?: Pick<PortalDefinition, 'tendersUrl' | 'accessMode'>): boolean {
  const head = (body || '').trimStart().slice(0, 1200);
  if (!head) return false;
  if (/^<(?:rss|feed|rdf:RDF)\b/i.test(head)) return true;
  if (/^<\?xml\b/i.test(head) && /<(?:rss|feed|rdf:RDF)\b/i.test(head)) return true;
  if (portal?.accessMode === 'rss' && /<(?:item|entry)\b/i.test(head)) return true;
  return false;
}

/**
 * Parses Google Alerts Atom feeds and standard RSS 2.0 / WordPress feeds into `RawScrapedItem[]`.
 */
export function parseRssOrAtomFeed(xml: string, portal: PortalDefinition): RawScrapedItem[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const items: RawScrapedItem[] = [];
  const seen = new Set<string>();

  const pushItem = (params: {
    rawTitle: string;
    rawLink: string;
    rawSummary: string;
    rawDate: string;
    rawAuthor: string;
    enclosureUrl?: string;
  }) => {
    const title = stripHtmlMarkup(params.rawTitle);
    if (!title || title.length <= 5) return;

    const directUrl = unwrapFeedLink(params.rawLink, portal);
    if (isNonBidEvaluationOrPlanTitle(title, directUrl)) return;

    const dedupeKey = `${directUrl.toLowerCase()}::${title.toLowerCase()}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    const summary = stripHtmlMarkup(params.rawSummary);
    const combinedText = `${title} ${summary}`;
    const publishDate = parseIsoOrPubDate(params.rawDate);
    const { closingDate } = extractDatesFromText(combinedText);
    const referenceNo = extractRefFromText(combinedText);
    const organization = organizationFromUrlOrFeed(directUrl, params.rawAuthor, portal);
    const attachmentUrls = collectFeedDocumentUrls(params.rawSummary, directUrl, portal);
    if (params.enclosureUrl) {
      const enc = unwrapFeedLink(params.enclosureUrl, portal);
      if (enc !== portal.tendersUrl && !attachmentUrls.includes(enc)) {
        attachmentUrls.push(enc);
      }
    }

    items.push({
      referenceNo,
      title: title.slice(0, 260),
      organization,
      directUrl,
      publishDate,
      closingDate,
      description: summary.slice(0, 800),
      attachmentUrls
    });
  };

  // Atom <entry> (Google Alerts, modern Atom feeds)
  $('feed > entry, entry').each((_, el) => {
    const $entry = $(el);
    const rawTitle = $entry.children('title').first().text();
    const linkEl = $entry.children('link[rel="alternate"]').first();
    const fallbackLinkEl = $entry.children('link').first();
    const rawLink = linkEl.attr('href') || fallbackLinkEl.attr('href') || fallbackLinkEl.text();
    const rawSummary = $entry.children('content').first().text() || $entry.children('summary').first().text();
    const rawDate = $entry.children('published').first().text() || $entry.children('updated').first().text();
    const rawAuthor = $entry.find('author > name').first().text();
    pushItem({ rawTitle, rawLink, rawSummary, rawDate, rawAuthor });
  });

  // RSS 2.0 / RDF <item> (WordPress /feed/, agency RSS feeds)
  if (items.length === 0) {
    $('channel > item, item').each((_, el) => {
      const $item = $(el);
      const rawTitle = $item.children('title').first().text();
      const rawLink = $item.children('link').first().text() || $item.children('guid').first().text();
      const rawSummary =
        $item.children('content\\:encoded').first().text() || $item.children('description').first().text();
      const rawDate = $item.children('pubDate').first().text() || $item.children('dc\\:date').first().text();
      const rawAuthor = $item.children('dc\\:creator').first().text() || $item.children('author').first().text();
      const enclosureUrl = $item.children('enclosure').first().attr('url');
      pushItem({ rawTitle, rawLink, rawSummary, rawDate, rawAuthor, enclosureUrl });
    });
  }

  return items;
}
