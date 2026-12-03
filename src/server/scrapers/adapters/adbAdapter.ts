import type { AnyNode } from 'domhandler';
import * as cheerio from 'cheerio';
import { isDownloadableCandidateUrl } from '../../../shared/documentUtils.js';
import { endOfPktDayMs } from '../../../shared/pktDate.js';
import type { BidBrief } from '../../../shared/types.js';
import { parseDateString } from '../../domain/dateParser.js';
import { isAdbDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { isValidReferenceNo } from '../../domain/referenceNo.js';
import { RawScrapedItem, ScrapeResult, isNonBidEvaluationOrPlanTitle, sanitizeScrapedItems } from '../parserHelpers.js';
import { isAuctionOrDisposalTender } from '../scraperUtils.js';
import type { AdapterDetailContext, DetailEnrichmentResult, PortalAdapter } from './types.js';

export const ADB_BASE_URL = 'https://www.adb.org';

const PK_LOCATIONS: ReadonlyArray<[RegExp, string]> = [
  [/\bislamabad\b/i, 'Islamabad'],
  [/\bkarachi\b/i, 'Karachi'],
  [/\blahore\b/i, 'Lahore'],
  [/\bpeshawar\b/i, 'Peshawar'],
  [/\bquetta\b/i, 'Quetta'],
  [/\bmultan\b/i, 'Multan'],
  [/\bfaisalabad\b/i, 'Faisalabad'],
  [/\brawalpindi\b/i, 'Rawalpindi'],
  [/\bhyderabad\b/i, 'Hyderabad'],
  [/\bsukkur\b/i, 'Sukkur'],
  [/\bsindh\b/i, 'Sindh'],
  [/\bpunjab\b/i, 'Punjab'],
  [/\bbalochistan\b/i, 'Balochistan'],
  [/\bkhyber\s+pakhtunkhwa\b|\bkpk?\b/i, 'Khyber Pakhtunkhwa']
];

function cleanText(val?: string | null): string {
  return typeof val === 'string' ? val.replace(/\s+/g, ' ').trim() : '';
}

function inferAdbLocation(text: string): string {
  for (const [re, label] of PK_LOCATIONS) {
    if (re.test(text)) return `${label}, Pakistan`;
  }
  return 'Pakistan';
}

function resolveAdbUrl(href?: string | null): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed === '#' || /^javascript:/i.test(trimmed)) return null;
  try {
    return new URL(trimmed, ADB_BASE_URL).toString();
  } catch {
    return null;
  }
}

export interface AdbNoticeSignal {
  title: string;
  country?: string;
  noticeType?: string;
  status?: string;
  selectionScope?: string;
}

/**
 * Filters ADB tender notices strictly to active Pakistan firm-level procurements
 * (excluding Individual Consultants, Contract Awards, GPNs, Cancelled/Closed notices, and non-Pakistan projects).
 */
export function isAdbFirmNotice(notice: AdbNoticeSignal): boolean {
  const title = cleanText(notice.title);
  if (!title || isNonBidEvaluationOrPlanTitle(title) || isAuctionOrDisposalTender(title)) {
    return false;
  }

  const country = cleanText(notice.country);
  if (country && !/pakistan|\bpak\b/i.test(country)) {
    return false;
  }

  const status = cleanText(notice.status);
  if (/\b(?:cancel(?:led|ed)?|closed|awarded|expired|completed|archived)\b/i.test(status)) {
    return false;
  }

  const noticeType = cleanText(notice.noticeType);
  if (
    /^\s*individual\s*$/i.test(noticeType) ||
    /\b(?:contracts?\s+awarded|contract\s+award|general\s+procurement\s+notice|gpn|advance\s+action\s+awarded)\b/i.test(
      noticeType
    )
  ) {
    return false;
  }

  const scopeText = `${title} ${noticeType} ${cleanText(notice.selectionScope)}`;
  if (
    /\bindividual\s+consultant(?:s|ing)?\b|\bcsrn\s*[-–]?\s*individual\b|\bnational\s+individual\b|\binternational\s+individual\b/i.test(
      scopeText
    )
  ) {
    return false;
  }

  return true;
}

function isAdbListingTargetUrl(url: string): boolean {
  if (isAdbDetailDiscoveryUrl(url, 'adb')) return true;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'adb.org' && !host.endsWith('.adb.org')) return false;
    if (/\/projects\/tenders\/country\//i.test(parsed.pathname)) return false;
    if (/^\/projects\/tenders\/?$/i.test(parsed.pathname)) return false;
    if (/\/sites\/default\/files\/tenders\//i.test(parsed.pathname)) return true;
    if (host === 'selfservice.adb.org') return true;
    return false;
  } catch {
    return false;
  }
}

function extractSearchStaxField($card: cheerio.Cheerio<AnyNode>, labelRe: RegExp): string {
  for (const el of $card.find('.searchstax-search-result-common').toArray()) {
    const $el = $card.find(el);
    const strongLabel = cleanText($el.find('strong').first().text()).replace(/:$/, '');
    if (!strongLabel || !labelRe.test(strongLabel)) continue;
    const fullText = cleanText($el.text());
    const idx = fullText.indexOf(':');
    return idx >= 0 ? cleanText(fullText.slice(idx + 1)) : cleanText(fullText.replace(strongLabel, ''));
  }
  return '';
}

function parseSearchStaxAdbCards($: cheerio.CheerioAPI, cards: AnyNode[], portal: PortalDefinition): ScrapeResult {
  const items: RawScrapedItem[] = [];
  const seenUrls = new Set<string>();

  for (const el of cards) {
    const $card = $(el);
    const linkEl = $card
      .find('a.searchstax-search-result-title, .searchstax-search-result-title-container a[href]')
      .first();
    const directUrl = resolveAdbUrl(linkEl.attr('href'));
    if (!directUrl || !isAdbListingTargetUrl(directUrl) || seenUrls.has(directUrl)) continue;

    const title = cleanText(linkEl.text());
    if (!title || title.length < 6) continue;

    const cardText = cleanText($card.text());
    const status = extractSearchStaxField($card, /^Status$/i);
    const deadlineText = extractSearchStaxField($card, /^Deadline$/i);
    const country = extractSearchStaxField($card, /^Country\/Economy$/i);
    const sector = extractSearchStaxField($card, /^Sector$/i);
    const postingDateText = extractSearchStaxField($card, /^Posting\s+Date$/i);
    const noticeType = extractSearchStaxField($card, /^Notice\s+Type$/i);
    const approvalNumber = extractSearchStaxField($card, /^Approval\s+Number$/i);

    if (!isAdbFirmNotice({ title, country, noticeType, status, selectionScope: cardText })) {
      continue;
    }

    const closingDate = deadlineText ? parseDateString(deadlineText) : null;
    const publishDate = postingDateText ? (parseDateString(postingDateText) ?? undefined) : undefined;

    let referenceNo: string | undefined;
    const projectPrefix = title.match(/^(\d{4,6}-\d{2,4})\s*:/)?.[1];
    if (projectPrefix && isValidReferenceNo(projectPrefix)) {
      referenceNo = projectPrefix;
    } else if (approvalNumber) {
      const cleanedApproval = approvalNumber.replace(/^(?:Loan|Grant|TA)\s*(?:No\.?|#|:)?\s*/i, '').trim();
      if (isValidReferenceNo(cleanedApproval)) {
        referenceNo = cleanedApproval;
      } else if (/^\d{4,8}$/.test(cleanedApproval)) {
        referenceNo = `ADB-${cleanedApproval}`;
      }
    }

    const attachmentUrls: string[] = [];
    if (isDownloadableCandidateUrl(directUrl)) {
      attachmentUrls.push(directUrl);
    }
    $card.find('a[href]').each((_idx, a) => {
      const resolved = resolveAdbUrl($(a).attr('href'));
      if (resolved && isDownloadableCandidateUrl(resolved) && !attachmentUrls.includes(resolved)) {
        attachmentUrls.push(resolved);
      }
    });

    const metaParts: string[] = [];
    if (noticeType) metaParts.push(`[${noticeType}]`);
    if (sector) metaParts.push(`Sector: ${sector}`);
    if (approvalNumber) metaParts.push(`Approval Number: ${approvalNumber}`);
    if (postingDateText) metaParts.push(`Posting Date: ${postingDateText}`);
    const description = cleanText(`${metaParts.join(' ')} ${cardText}`).slice(0, 800);

    seenUrls.add(directUrl);
    items.push({
      title,
      organization: 'Asian Development Bank (Pakistan)',
      referenceNo,
      directUrl,
      publishDate,
      closingDate,
      location: inferAdbLocation(`${title} ${cardText}`),
      description,
      attachmentUrls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
      isCorrigendum: /\b(?:corrigendum|addendum|amendment|extension)\b/i.test(cardText)
    });
  }

  return {
    items: sanitizeScrapedItems(items, portal),
    hitlRequired: false
  };
}

/**
 * Parses ADB `/projects/tenders` SearchStax cards and legacy HTML tables / Drupal Views cards into canonical `RawScrapedItem[]`.
 */
export function parseAdbListingHtml(html: string, portal: PortalDefinition): ScrapeResult {
  const $ = cheerio.load(html);
  const searchStaxCards = $('.searchstax-tender-result').toArray();
  const activeSearchStaxCards =
    searchStaxCards.length > 0
      ? searchStaxCards
      : $('#site-search[data-content="tenders"] .searchstax-search-result').toArray();
  if (activeSearchStaxCards.length > 0) {
    return parseSearchStaxAdbCards($, activeSearchStaxCards, portal);
  }

  const items: RawScrapedItem[] = [];
  const seenUrls = new Set<string>();

  const rows = $('table tbody tr, .views-row, .item-list li.views-row, article.tender-item').toArray();
  for (const el of rows) {
    const $row = $(el);
    const linkEl = $row.find('a[href*="/projects/tenders/"], a[href*="adb.org/projects/tenders/"]').first();
    const fallbackLink = linkEl.length > 0 ? linkEl : $row.find('a[href]').first();
    const rawHref = fallbackLink.attr('href');
    const directUrl = resolveAdbUrl(rawHref);
    if (!directUrl || !isAdbDetailDiscoveryUrl(directUrl, 'adb')) continue;
    if (seenUrls.has(directUrl)) continue;

    const title = cleanText(fallbackLink.text() || $row.find('h2, h3, .views-field-title').first().text());
    if (!title || title.length < 6) continue;

    const rowText = cleanText($row.text());
    const cells = $row
      .find('td')
      .toArray()
      .map(td => cleanText($(td).text()));

    const country =
      cleanText($row.find('.views-field-field-country, .field--name-field-country, [data-label="Country"]').text()) ||
      (cells.find(c => /\bpakistan\b/i.test(c)) ?? '');

    const noticeType =
      cleanText(
        $row
          .find(
            '.views-field-field-tender-type, .views-field-field-notice-type, .field--name-field-tender-type, [data-label*="Type"]'
          )
          .text()
      ) ||
      (cells.find(c =>
        /\b(?:invitation for bids|ifb|prequalification|rfp|consulting services|csrn|contract award|general procurement notice|advance notice)\b/i.test(
          c
        )
      ) ??
        '');

    const status =
      cleanText($row.find('.views-field-field-tender-status, .views-field-status, [data-label*="Status"]').text()) ||
      (cells.find(c => /\b(?:active|open|closed|cancelled|canceled|awarded)\b/i.test(c)) ?? '');

    if (!isAdbFirmNotice({ title, country, noticeType, status, selectionScope: rowText })) {
      continue;
    }

    let referenceNo: string | undefined;
    const rawRefCandidate =
      cleanText(
        $row
          .find('.views-field-field-loan-number, .views-field-field-reference-no, .views-field-field-project-number')
          .text()
      ).replace(/^(?:Loan|Grant|TA|Package|Project|Ref)\s*(?:No\.?|#|:)?\s*/i, '') ||
      (rowText.match(
        /\b(?:Loan|Grant|TA|Package|Project|Ref)\s*(?:No\.?|#|:)?\s*([A-Z0-9][A-Z0-9\-/]{3,28})\b/i
      )?.[1] ??
        '');
    if (rawRefCandidate && isValidReferenceNo(rawRefCandidate)) {
      referenceNo = rawRefCandidate;
    }

    let closingDate: string | null = null;
    const deadlineText = cleanText(
      $row
        .find('.views-field-field-deadline, .views-field-field-closing-date, .field--name-field-closing-date, time')
        .text()
    );
    const dateCandidates = [
      deadlineText,
      ...cells.filter(c => /\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d{4}-\d{2}-\d{2}/.test(c))
    ].filter(Boolean);

    for (const candidate of dateCandidates) {
      const parsed = parseDateString(candidate);
      if (parsed) {
        closingDate = parsed;
        break;
      }
    }

    const attachmentUrls: string[] = [];
    $row.find('a[href]').each((_idx, a) => {
      const resolved = resolveAdbUrl($(a).attr('href'));
      if (
        resolved &&
        resolved !== directUrl &&
        isDownloadableCandidateUrl(resolved) &&
        !attachmentUrls.includes(resolved)
      ) {
        attachmentUrls.push(resolved);
      }
    });

    const organization =
      cleanText($row.find('.views-field-field-executing-agency, .views-field-field-agency').text()) ||
      'Asian Development Bank (Pakistan)';

    const isCorrigendum = /\b(?:corrigendum|addendum|amendment|extension)\b/i.test(rowText);

    seenUrls.add(directUrl);
    items.push({
      title,
      organization,
      referenceNo,
      directUrl,
      closingDate,
      location: inferAdbLocation(`${title} ${rowText}`),
      description: cleanText(`${noticeType ? `[${noticeType}] ` : ''}${rowText}`).slice(0, 800),
      attachmentUrls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
      isCorrigendum
    });
  }

  return {
    items: sanitizeScrapedItems(items, portal),
    hitlRequired: false
  };
}

/**
 * Parses an ADB tender detail page into enriched text, deadline, `BidBrief`, and attachments.
 */
export function parseAdbDetailHtml(html: string): {
  extractedText: string;
  closingDateISO: string | null;
  referenceNo: string | null;
  issuingOrg: string | null;
  attachmentUrls: string[];
  bidBrief: BidBrief;
} {
  const $ = cheerio.load(html);
  $('script, style, nav, header, footer').remove();

  const mainEl = $('main, article, .node--type-tender, .region-content').first();
  const scopeEl = mainEl.length > 0 ? mainEl : $('body');
  const fullText = cleanText(scopeEl.text());

  const attachmentUrls: string[] = [];
  scopeEl.find('a[href]').each((_idx, a) => {
    const resolved = resolveAdbUrl($(a).attr('href'));
    if (resolved && isDownloadableCandidateUrl(resolved) && !attachmentUrls.includes(resolved)) {
      attachmentUrls.push(resolved);
    }
  });

  const fieldValue = (labelRe: RegExp): string => {
    for (const tr of scopeEl.find('tr, .field, li').toArray()) {
      const txt = cleanText($(tr).text());
      if (labelRe.test(txt)) {
        const afterColon = txt.split(/:\s*/, 2)[1];
        if (afterColon) return cleanText(afterColon);
      }
    }
    return '';
  };

  const deadlineRaw = fieldValue(/(?:deadline|closing\s+date|submission\s+date)/i);
  const closingDateISO = deadlineRaw ? parseDateString(deadlineRaw) : null;

  const rawRef = fieldValue(/(?:loan|grant|project|package|reference)\s*(?:no|number)?/i);
  const referenceNo = rawRef && isValidReferenceNo(rawRef) ? rawRef : null;
  const issuingOrg = fieldValue(/(?:executing\s+agency|implementing\s+agency|procuring\s+entity|agency)/i) || null;
  const method = fieldValue(/(?:procurement\s+method|selection\s+method|notice\s+type|tender\s+type)/i);
  const deliverables = fieldValue(/(?:scope|objective|description|summary)/i) || fullText.slice(0, 600);

  const bidBrief: BidBrief = {
    bidSecurityAmount: null,
    tenderFee: null,
    requiredExperience: null,
    bidMethod: method || null,
    deliverablesSummary: deliverables ? [deliverables.slice(0, 600)] : [],
    requiredRegistrations: ['ADB Member Country Eligibility', 'Firm Experience & Qualification']
  };

  return {
    extractedText: fullText.slice(0, 12_000),
    closingDateISO,
    referenceNo,
    issuingOrg,
    attachmentUrls,
    bidBrief
  };
}

export const adbAdapter: PortalAdapter = {
  portalIds: ['adb'],

  parseHtml($: cheerio.CheerioAPI, portal: PortalDefinition) {
    const parsed = parseAdbListingHtml($.html(), portal);
    const hasSearchStaxUi = $('.searchstax-tender-result, .search-feedback-container').length > 0;
    return {
      matched: parsed.items.length > 0 || hasSearchStaxUi,
      items: parsed.items,
      stopOnEmpty: hasSearchStaxUi,
      sanitize: false
    };
  },

  isDetailDiscoveryUrl: (url: string) => isAdbDetailDiscoveryUrl(url, 'adb'),

  async enrichDetail(ctx: AdapterDetailContext): Promise<DetailEnrichmentResult | null> {
    if (!ctx.tender.direct_url || !isAdbDetailDiscoveryUrl(ctx.tender.direct_url, 'adb')) {
      return null;
    }

    const html = await ctx.fetchHtml(ctx.tender.direct_url);
    if (!html || /cloudflare|just a moment|attention required/i.test(html.slice(0, 1500))) {
      return { handled: true, checked: false };
    }

    const parsed = parseAdbDetailHtml(html);
    const closeMs = parsed.closingDateISO ? endOfPktDayMs(parsed.closingDateISO) : null;
    const isFutureClosing = closeMs !== null && closeMs > Date.now();

    return {
      handled: true,
      checked: true,
      extractedText: parsed.extractedText || undefined,
      discoveredUrls: parsed.attachmentUrls,
      fieldUpdates: {
        ...(parsed.closingDateISO && isFutureClosing && !ctx.tender.closing_date
          ? { closing_date: parsed.closingDateISO }
          : {}),
        ...(parsed.referenceNo && !ctx.tender.reference_no ? { reference_no: parsed.referenceNo } : {}),
        ...(parsed.issuingOrg ? { organization: parsed.issuingOrg } : {}),
        bid_brief: parsed.bidBrief
      }
    };
  }
};
