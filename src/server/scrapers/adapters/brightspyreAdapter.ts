import type { AnyNode } from 'domhandler';
import * as cheerio from 'cheerio';
import { isCorrigendumLabel } from '../../../shared/documentUtils.js';
import { cleanHtmlText, RawScrapedItem, resolvePortalUrl } from '../parserHelpers.js';
import { normalizeExtractedDate } from '../../domain/dateParser.js';
import { isBrightspyreDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { decodeHtmlEntities } from '../../domain/tenderSummary.js';
import { detectHtmlAccessBlock } from './guards.js';
import type { PortalAdapter } from './types.js';
import { asErrorLike } from '../../../shared/errors.js';

const BRIGHTSPYRE_DETAIL_MAX_CHARS = 25_000;

const FIRM_PROCUREMENT_SIGNAL_RX =
  /\b(?:rfp|rfq|eoi|expression\s+of\s+interest|tender|terms\s+of\s+reference|consulting\s+firm|consultancy\s+firm|firms?|organizations?|companies|invites?\s+bids|invitation\s+to\s+bid|request\s+for\s+proposals?|request\s+for\s+quotations?|pre[\s-]?qualification)\b/i;

const FIRM_AND_INDIVIDUAL_RX =
  /\bfirms?\s*[\/&]\s*individual|firms?\s+(?:or|and)\s+individual|individual\s*[\/&]\s*firm/i;

const INDIVIDUAL_ONLY_RX =
  /\b(?:individual\s+consultant(?:s)?\s+only|stta\b|short[\s-]?term\s+technical\s+assistant|associate\s+consultant|submit\s+(?:your\s+)?(?:updated\s+)?cv)\b/i;

const HR_EMPLOYMENT_RX = /\b(?:full[\s-]?time|part[\s-]?time|internship|permanent)\b/i;

export function isFirmLevelBrightspyreNotice(params: {
  title: string;
  description?: string;
  occupationalCategory?: string;
  employmentType?: string;
}): boolean {
  const category = (params.occupationalCategory || '').trim();
  const employmentType = (params.employmentType || '').trim();

  // Always keep explicit Tender notices
  if (/\btender\b/i.test(category)) {
    return true;
  }

  // Reject standard HR employment posts
  if (HR_EMPLOYMENT_RX.test(employmentType)) {
    return false;
  }

  const combined = `${params.title} ${params.description || ''}`.replace(/\s+/g, ' ').trim();
  if (!combined) return false;

  // Notices explicitly open to "firm / individual consultant" are kept per operator decision
  if (FIRM_AND_INDIVIDUAL_RX.test(combined)) {
    return true;
  }

  // Reject individual-only STTA / CV-based consultant roles
  if (INDIVIDUAL_ONLY_RX.test(combined)) {
    return false;
  }

  // Require at least one firm-level procurement signal
  return FIRM_PROCUREMENT_SIGNAL_RX.test(combined);
}

function readRdfaText($el: cheerio.Cheerio<AnyNode>): string {
  const attr = $el.attr('content');
  if (attr && attr.trim()) return decodeHtmlEntities(attr.trim());
  return decodeHtmlEntities(cleanHtmlText($el.text()));
}

export const brightspyreAdapter: PortalAdapter = {
  portalIds: ['brightspyre'],
  isDetailDiscoveryUrl: isBrightspyreDetailDiscoveryUrl,

  parseHtml($, portal) {
    const cards = $('[typeof="JobPosting"]');
    if (cards.length === 0) {
      return { matched: false, items: [], sanitize: true };
    }

    const items: RawScrapedItem[] = [];
    cards.each((_, cardEl) => {
      const card = $(cardEl);
      const titleLink = card.find('a.title-job').first();
      const title = cleanHtmlText(titleLink.text());
      const href = titleLink.attr('href');
      if (!title || title.length < 5 || !href) return;

      const directUrl = resolvePortalUrl(href, portal);
      const organization =
        cleanHtmlText(card.find('[property="hiringOrganization"] [property="name"]').first().text()) ||
        cleanHtmlText(card.find('[property="hiringOrganization"]').first().text()) ||
        'BrightSpyre Donor / NGO';

      const rawPublish = readRdfaText(card.find('[property="datePosted"]').first());
      const rawClosing = readRdfaText(card.find('[property="validThrough"]').first());
      const publishDate =
        rawPublish && normalizeExtractedDate(rawPublish)
          ? /^\d{4}-\d{2}-\d{2}$/.test(rawPublish)
            ? rawPublish
            : normalizeExtractedDate(rawPublish)!
          : undefined;
      const closingDate = rawClosing ? normalizeExtractedDate(rawClosing) : null;
      const occupationalCategory = readRdfaText(card.find('[property="occupationalCategory"]').first());
      const employmentType = readRdfaText(card.find('[property="employmentType"]').first());
      const description = readRdfaText(card.find('[property="description"]').first());

      if (
        !isFirmLevelBrightspyreNotice({
          title,
          description,
          occupationalCategory,
          employmentType
        })
      ) {
        return;
      }

      const locationTags: string[] = [];
      card.find('ul li.tags-default a').each((__, tagEl) => {
        const tag = cleanHtmlText($(tagEl).text());
        if (tag && !/^(tender|consultancy|rfp|eoi)$/i.test(tag)) {
          locationTags.push(tag);
        }
      });

      const attachmentUrls: string[] = [];
      card.find('a[href]').each((__, aEl) => {
        const linkHref = $(aEl).attr('href');
        if (!linkHref) return;
        if (/uploadtor\/|\.pdf(?:\?|$)/i.test(linkHref)) {
          attachmentUrls.push(resolvePortalUrl(linkHref, portal));
        }
      });

      items.push({
        title,
        organization,
        directUrl,
        publishDate,
        closingDate,
        location: locationTags.length > 0 ? locationTags.join(', ') : 'Pakistan',
        description: description || undefined,
        isCorrigendum: isCorrigendumLabel(title) || undefined,
        attachmentUrls: attachmentUrls.length > 0 ? Array.from(new Set(attachmentUrls)) : undefined
      });
    });

    return { matched: true, items, sanitize: true, stopOnEmpty: true };
  },

  async enrichDetail(ctx) {
    const html = await ctx.fetchHtml(ctx.tender.direct_url);
    if (!html) {
      return { handled: true, checked: false };
    }

    const $ = cheerio.load(html);
    if (detectHtmlAccessBlock($, html, ctx.portal)) {
      return { handled: true, checked: false };
    }
    const discoveredUrls = new Set<string>();
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href');
      if (!href) return;
      if (/uploadtor\/|\.pdf(?:\?|$)|\.docx?(?:\?|$)/i.test(href)) {
        try {
          const fallbackBase = /uploadtor\//i.test(href)
            ? 'https://www.brightspyre.com'
            : ctx.portal.tendersUrl || ctx.portal.baseUrl || 'https://www.brightspyre.com';
          const abs = /^https?:\/\//i.test(href) ? href : new URL(href, fallbackBase).toString();
          discoveredUrls.add(abs);
        } catch {
          // Ignore malformed URL
        }
      }
    });

    const descEl = $('[property="description"], .job-description, .description, article, main').first();
    const instructionEl = $('#instruction').first();
    $('script, style, nav, footer, header').remove();
    const mainText = decodeHtmlEntities(cleanHtmlText(descEl.text() || $('body').text()));
    const instructionText = decodeHtmlEntities(cleanHtmlText(instructionEl.text()));
    let combinedText = mainText;
    if (instructionText) {
      const strippedInstruction = instructionText.replace(/^(?:apply\s*by\s*:|application\s+process)\s*/i, '').trim();
      const probe = strippedInstruction.slice(0, 80).toLowerCase();
      if (probe && !mainText.toLowerCase().includes(probe)) {
        combinedText = combinedText ? `${combinedText}\n\n${instructionText}` : instructionText;
      }
    }
    const detailText = combinedText.slice(0, BRIGHTSPYRE_DETAIL_MAX_CHARS);

    const existingDesc = (ctx.tender.description || '').trim();
    const isTruncatedDesc =
      !existingDesc || /\.{3,}$/.test(existingDesc) || detailText.length > existingDesc.length + 80;
    const fieldUpdates = detailText && isTruncatedDesc ? { description: detailText.slice(0, 4000) } : undefined;

    return {
      handled: true,
      checked: true,
      fieldUpdates,
      extractedText: detailText || undefined,
      detailText: detailText || undefined,
      discoveredUrls: Array.from(discoveredUrls)
    };
  },

  async postProcessListings(items, portal, ctx) {
    try {
      const consultancyUrl = `${portal.baseUrl.replace(/\/+$/, '')}/jobs?category=287`;
      const fetchedConsult = await ctx.fetchHtml(consultancyUrl, ctx.cookies, ctx.timeoutMs);
      const consultResult = ctx.parseAndSanitize(fetchedConsult.html);
      const merged = [...items];
      const seen = new Set(merged.map(it => (it.directUrl || it.title).toLowerCase()));
      for (const cItem of consultResult) {
        const key = (cItem.directUrl || cItem.title).toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(cItem);
        }
      }
      return merged;
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      console.warn(`[Crawler] BrightSpyre consultancy category (?category=287) fetch failed:`, err?.message || err);
      return items;
    }
  }
};
