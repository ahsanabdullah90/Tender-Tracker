import type { AnyNode } from 'domhandler';
import * as cheerio from 'cheerio';
import { isCorrigendumLabel, isDirectDocumentUrl } from '../../../shared/documentUtils.js';
import type { BidBrief } from '../../../shared/types.js';
import { isUndpDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { discoverUndpSharepointFiles } from '../../services/undpSharepointClient.js';
import { fetchHtmlSmart, isUsingRealFetchTransport } from '../crawlerDeps.js';
import { formatClosingDate, parseUndpDateString, parseUndpPublishDate } from '../../domain/dateParser.js';
import { isNonBidEvaluationOrPlanTitle, RawScrapedItem, resolvePortalUrl } from '../parserHelpers.js';
import { detectHtmlAccessBlock } from './guards.js';
import type { AdapterFieldUpdates, PortalAdapter } from './types.js';
import type { PortalDefinition } from '../../domain/portalList.js';

const UNDP_PAK_ORG = 'United Nations Development Programme (UNDP Pakistan)';

const PAKISTAN_OFFICE_OR_REF_RE = /\b(?:UNDP-PAK|PAKISTAN)\b/i;
const GLOBAL_OR_REGIONAL_OFFICE_RE = /\b(?:UNDP-HQ|GLOBAL|REGIONAL|UNCDF|UNV|RAS)\b/i;
const PAKISTAN_TITLE_RE = /\bpakistan\b/i;

const EXCLUDED_INDIVIDUAL_PROCESS_RE =
  /^\s*IC\b|\bindividual\s+contractor\b|\bindividual\s+consultant\b|\b(?:NPSA|IPSA|PSA)\b/i;
const EXCLUDED_INDIVIDUAL_TITLE_RE = /^(?:UNDP-)?IC[-:\s_0-9]/i;

const SECONDARY_REF_RE =
  /\b(UNDP-(?:RFP|ITB|RFQ|EOI|ITP|RFI|CFP|IC)-\d{4}-\d+(?:-[A-Z0-9]+)*|(?:RFP|ITB|RFQ|EOI)-PAK-\d{4}-\d+)\b/i;

const LEGACY_DOWNLOAD_RE = /\/download\.cfm\?(?:.*&)?doc_id=\d+/i;
const SHAREPOINT_ALLITEMS_RE = /undp\.sharepoint\.com\/sites\/Docs-Public\/.*\/AllItems\.aspx/i;
const SHAREPOINT_BOOTSTRAP_RE = /undp\.sharepoint\.com\/:f:\/s\/Docs-Public\//i;

function readCellTextWithLineBreaks($: cheerio.CheerioAPI, cellEl: AnyNode | undefined): string {
  const clone = $(cellEl).clone();
  clone.find('.vacanciesTable__cell__label').remove();
  clone.find('br').replaceWith(' ');
  return clone
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readBlockTextWithBreaks($: cheerio.CheerioAPI, el: AnyNode | undefined): string {
  const clone = $(el).clone();
  clone.find('br').replaceWith('\n');
  clone.find('p, li, h1, h2, h3, h4, h5, h6, tr, div').each((_, node) => {
    $(node).append('\n');
  });
  return clone
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeUndpDetailUrl(rawHref: string | undefined, portal: PortalDefinition): string {
  const resolved = resolvePortalUrl(rawHref, portal);
  try {
    const parsed = new URL(resolved);
    if (/\/view_negotiation\.cfm$/i.test(parsed.pathname)) {
      const negoId = parsed.searchParams.get('nego_id')?.trim();
      if (negoId && /^\d+$/.test(negoId)) {
        return `${parsed.origin}/view_negotiation.cfm?nego_id=${negoId}`;
      }
    }
    if (/\/view_notice\.cfm$/i.test(parsed.pathname)) {
      const noticeId = parsed.searchParams.get('notice_id')?.trim();
      if (noticeId && /^\d+$/.test(noticeId)) {
        return `${parsed.origin}/view_notice.cfm?notice_id=${noticeId}`;
      }
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/^(?:utm_|fbclid|gclid)/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return resolved;
  }
}

export function parseUndpReference(
  rawRef: string | undefined,
  title: string
): { referenceNo?: string; secondaryRef?: string; revision?: string } {
  const cleanedRef = (rawRef || '').replace(/\s+/g, ' ').trim();
  let referenceNo: string | undefined;
  let revision: string | undefined;

  const quantumMatch = cleanedRef.match(/^(UNDP-[A-Z]{2,5}-\d{3,})(?:[,/-](\d+))?$/i);
  if (quantumMatch) {
    referenceNo = quantumMatch[1].toUpperCase();
    revision = quantumMatch[2];
  } else if (/^\d{4,}$/.test(cleanedRef)) {
    referenceNo = `UNDP-NOTICE-${cleanedRef}`;
  } else if (cleanedRef.length >= 3) {
    referenceNo = cleanedRef;
  }

  const secMatch = title.match(SECONDARY_REF_RE)?.[1]?.toUpperCase();
  const secondaryRef = secMatch && secMatch !== referenceNo ? secMatch : undefined;

  return { referenceNo, secondaryRef, revision };
}

export function isPakistanUndpRow(params: { officeCountry: string; refNo: string; title: string }): boolean {
  const office = params.officeCountry.trim();
  const ref = params.refNo.trim();
  const title = params.title.trim();

  if (PAKISTAN_OFFICE_OR_REF_RE.test(office) || /^UNDP-PAK-/i.test(ref)) {
    return true;
  }
  if (GLOBAL_OR_REGIONAL_OFFICE_RE.test(office) && PAKISTAN_TITLE_RE.test(title)) {
    return true;
  }
  return false;
}

export function isExcludedUndpIndividualNotice(params: { process: string; title: string; rowClass?: string }): boolean {
  const process = params.process.trim();
  const title = params.title.trim();
  const rowClass = params.rowClass || '';

  if (process) {
    if (EXCLUDED_INDIVIDUAL_PROCESS_RE.test(process)) return true;
  } else if (/\bcountry_7\b/.test(rowClass)) {
    return true;
  }

  if (EXCLUDED_INDIVIDUAL_TITLE_RE.test(title)) {
    return true;
  }
  if (/\bindividual\s+(?:contractor|consultant)\b/i.test(title) && !/\bfirm\b/i.test(title)) {
    return true;
  }
  return false;
}

export interface UndpDetailParsed {
  title: string;
  process: string;
  office: string;
  isPakistan: boolean;
  isIndividualContractor: boolean;
  referenceNo?: string;
  secondaryRef?: string;
  revision?: string;
  closingDate: string | null;
  publishDate?: string;
  contact?: string;
  description: string;
  extractedText: string;
  bidBrief: BidBrief;
  directAttachments: string[];
  sharepointAllItemsUrl?: string;
  sharepointBootstrapUrl?: string;
}

function stripQuantumRegistrationFooter(text: string): string {
  return text
    .replace(
      /\bRegistration in Quantum\s*:[\s\S]*?(?=\bNote\s*:|\bAll the local supplier|\bThank you\b|\bRegards,|$)/i,
      ''
    )
    .trim();
}

function extractConciseScopeHeadline(cleanedIntro: string): string {
  const lines = cleanedIntro
    .split(/\n+/)
    .map(l => l.trim())
    .filter(Boolean)
    .filter(
      l =>
        !/^(?:UNDP-[A-Z]+-\d{4}-\d+|REQUEST FOR PROPOSAL|INVITATION TO BID|REQUEST FOR QUOTATION|EXPRESSION OF INTEREST|SECTION\s+\d+\s*:)/i.test(
          l
        )
    );
  return lines[0] || '';
}

export function parseUndpDetailHtml(html: string, portal: PortalDefinition): UndpDetailParsed | null {
  const $ = cheerio.load(html);
  const title = ($('.post-wrapper h2, main h2').first().text() || $('title').text() || '').replace(/\s+/g, ' ').trim();

  const metadata: Record<string, string> = {};
  let contact = '';
  $('.postMetadata__category').each((_, catEl) => {
    const label = $(catEl).find('h6').first().text().replace(/\s+/g, ' ').trim().toLowerCase();
    const pEl = $(catEl).find('p').first();
    if (!label || !pEl.length) return;
    const val = readBlockTextWithBreaks($, pEl.get(0)).replace(/\s+/g, ' ').trim();
    metadata[label] = val;
    if (label === 'contact') {
      contact = val;
    }
  });

  if (!title && Object.keys(metadata).length === 0) {
    return null;
  }

  const process = metadata['procurement process'] || '';
  const office = metadata['office'] || '';
  const rawRef = metadata['reference number'] || '';
  const { referenceNo, secondaryRef, revision } = parseUndpReference(rawRef, title);
  const closingDate = parseUndpDateString(metadata['deadline']);
  const publishDate = parseUndpPublishDate(metadata['published on']);

  const isPakistan = isPakistanUndpRow({ officeCountry: office, refNo: rawRef, title });
  const isIndividualContractor = isExcludedUndpIndividualNotice({ process, title });

  let introText = '';
  let hasQuantumPortal = /UNDP Quantum/i.test(html);
  let sharepointAllItemsUrl: string | undefined;
  let sharepointBootstrapUrl: string | undefined;
  const directAttachments: string[] = [];
  const seenAttachments = new Set<string>();

  const considerLink = (href?: string) => {
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('javascript:')) return;
    const abs = resolvePortalUrl(href, portal);
    if (!abs.startsWith('http')) return;
    if (!sharepointAllItemsUrl && SHAREPOINT_ALLITEMS_RE.test(abs)) {
      sharepointAllItemsUrl = abs;
      return;
    }
    if (!sharepointBootstrapUrl && SHAREPOINT_BOOTSTRAP_RE.test(abs)) {
      sharepointBootstrapUrl = abs;
      return;
    }
    if ((isDirectDocumentUrl(abs) || LEGACY_DOWNLOAD_RE.test(abs)) && !seenAttachments.has(abs)) {
      seenAttachments.add(abs);
      directAttachments.push(abs);
    }
  };

  $('.postContent').each((_, block) => {
    const blockEl = $(block);
    blockEl.find('a[href]').each((__, aEl) => considerLink($(aEl).attr('href')));

    const heading = blockEl.find('h2').first().text().replace(/\s+/g, ' ').trim().toLowerCase();
    const rawBlockText = readBlockTextWithBreaks($, block);
    if (/new supplier portal system of UNDP Quantum/i.test(rawBlockText)) {
      hasQuantumPortal = true;
      return;
    }
    if (heading === 'introduction' || (!introText && !/^documents\b/i.test(heading) && rawBlockText.length > 80)) {
      const clone = blockEl.clone();
      clone.find('h2').first().remove();
      const candidateIntro = readBlockTextWithBreaks($, clone.get(0));
      if (candidateIntro.length > introText.length) {
        introText = candidateIntro;
      }
    }
  });

  $('table.standard a[href]').each((_, aEl) => considerLink($(aEl).attr('href')));

  const cleanedIntro = stripQuantumRegistrationFooter(introText);
  const scopeHeadline = extractConciseScopeHeadline(cleanedIntro);

  const preBidMatch = cleanedIntro.match(/pre[-\s]?(?:proposal|bid)\s+(?:meeting|conference)[^\n]{0,180}/i)?.[0];
  const currencyMatches = Array.from(
    cleanedIntro.matchAll(/All the (?:local|international) suppliers?[^\n]{0,160}/gi),
    m => m[0].replace(/\s+/g, ' ').trim()
  );
  const bidSecurityMatch = cleanedIntro.match(
    /(?:bid\s+security|earnest\s+money)[^\n:]*[:\-]?\s*((?:PKR|Rs\.?|USD|\$)\s*[\d,]+(?:\.\d+)?)/i
  )?.[1];

  const metaParts = [
    process,
    secondaryRef ? `Ref: ${secondaryRef}` : '',
    revision ? `Amendment Rev ${revision}` : '',
    contact ? `Contact: ${contact}` : ''
  ].filter(Boolean);

  const descriptionParts = [
    scopeHeadline,
    preBidMatch ? preBidMatch.replace(/\s+/g, ' ').trim() : '',
    metaParts.join(' · ')
  ].filter(Boolean);
  const description = descriptionParts.join(' — ').slice(0, 650);

  const deliverablesSummary: string[] = [];
  if (scopeHeadline) deliverablesSummary.push(scopeHeadline.slice(0, 220));
  if (secondaryRef) deliverablesSummary.push(`Solicitation Ref: ${secondaryRef}`);
  if (preBidMatch) deliverablesSummary.push(preBidMatch.replace(/\s+/g, ' ').trim().slice(0, 180));
  if (currencyMatches.length > 0) deliverablesSummary.push(currencyMatches.join(' | ').slice(0, 200));
  if (contact) deliverablesSummary.push(`Contact: ${contact}`);

  const bidBrief: BidBrief = {
    bidSecurityAmount: bidSecurityMatch || null,
    tenderFee: null,
    requiredRegistrations: hasQuantumPortal ? ['UNDP Quantum Supplier Portal'] : [],
    requiredExperience: null,
    deliverablesSummary: deliverablesSummary.slice(0, 5),
    bidMethod: process
      ? hasQuantumPortal
        ? `${process} (UNDP Quantum)`
        : process
      : hasQuantumPortal
        ? 'UNDP Quantum eTendering'
        : null
  };

  const fullExtracted = [
    title ? `Title: ${title}` : '',
    referenceNo ? `Reference: ${referenceNo}` : '',
    secondaryRef ? `Solicitation Ref: ${secondaryRef}` : '',
    process ? `Procurement Process: ${process}` : '',
    office ? `Office: ${office}` : '',
    closingDate ? `Deadline: ${formatClosingDate(closingDate)}` : '',
    contact ? `Contact: ${contact}` : '',
    cleanedIntro
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 12_000);

  return {
    title,
    process,
    office,
    isPakistan,
    isIndividualContractor,
    referenceNo,
    secondaryRef,
    revision,
    closingDate,
    publishDate,
    contact: contact || undefined,
    description,
    extractedText: fullExtracted,
    bidBrief,
    directAttachments,
    sharepointAllItemsUrl,
    sharepointBootstrapUrl
  };
}

export const undpAdapter: PortalAdapter = {
  portalIds: ['undp'],
  transport: {
    degradedTimeoutMs: 45000,
    forwardResponseCookiesOnPagination: false
  },
  isDetailDiscoveryUrl: (url: string) => isUndpDetailDiscoveryUrl(url, 'undp'),

  parseHtml($, portal) {
    const rows = $('.vacanciesTable a.vacanciesTable__row, a.vacanciesTableLink.vacanciesTable__row');
    if (rows.length === 0) {
      return { matched: false, items: [] };
    }

    const items: RawScrapedItem[] = [];
    const seenUrls = new Set<string>();

    rows.each((_, el) => {
      const cells = $(el).find('.vacanciesTable__cell');
      if (cells.length < 4) return;

      const title = readCellTextWithLineBreaks($, cells.get(0));
      const rawRef = readCellTextWithLineBreaks($, cells.get(1));
      const officeCountry = readCellTextWithLineBreaks($, cells.get(2));
      const process = readCellTextWithLineBreaks($, cells.get(3));
      const deadlineText = cells.length >= 5 ? readCellTextWithLineBreaks($, cells.get(4)) : '';
      const postedText = cells.length >= 6 ? readCellTextWithLineBreaks($, cells.get(5)) : '';

      if (!title || title.length <= 5) return;

      const directUrl = normalizeUndpDetailUrl($(el).attr('href'), portal);
      if (seenUrls.has(directUrl)) return;
      seenUrls.add(directUrl);

      if (!isPakistanUndpRow({ officeCountry, refNo: rawRef, title })) return;
      if (
        isExcludedUndpIndividualNotice({
          process,
          title,
          rowClass: $(el).attr('class')
        })
      ) {
        return;
      }
      if (isNonBidEvaluationOrPlanTitle(title, directUrl)) return;

      const { referenceNo, secondaryRef, revision } = parseUndpReference(rawRef, title);
      const closingDate = parseUndpDateString(deadlineText);
      const publishDate = parseUndpPublishDate(postedText);

      const summaryTags = [
        process,
        secondaryRef ? `Ref: ${secondaryRef}` : '',
        revision ? `Amendment Rev ${revision}` : '',
        'UNDP Pakistan'
      ].filter(Boolean);

      items.push({
        referenceNo,
        title,
        organization: UNDP_PAK_ORG,
        directUrl,
        publishDate,
        closingDate,
        location: 'Pakistan',
        description: summaryTags.join(' · ').slice(0, 350),
        isCorrigendum: Boolean(revision) || isCorrigendumLabel(title),
        attachmentUrls: []
      });
    });

    // Always stopOnEmpty: true when .vacanciesTable matched so 0 Pakistan firm tenders on an
    // active global UNDP board never triggers genericAdapter or AI DOM scraping of foreign tenders.
    return { matched: true, items, stopOnEmpty: true, sanitize: false };
  },

  async scrapeListings(portal, ctx) {
    const timeoutMs = ctx.degradedMode ? 45000 : 25000;
    let html: string;
    try {
      const fetched = await fetchHtmlSmart(portal.tendersUrl, portal.sessionCookies, timeoutMs);
      html = fetched.html;
    } catch {
      // Fall back to scrapePortal's standard retry + HTTP 404/410/500 Auto-Healer pipeline
      return null;
    }
    const $ = cheerio.load(html);

    const blocked = detectHtmlAccessBlock($, html, portal);
    if (blocked) {
      return { ...blocked, pagesScanned: 1 };
    }

    const parsed = undpAdapter.parseHtml!($, portal);
    const items = parsed.items;
    const knownMap = ctx.getKnownMap();

    const targetsToEnrich = items
      .filter(item => {
        if (!knownMap) return true;
        const known = knownMap.get(item.directUrl.toLowerCase());
        if (!known) return true;
        if (item.isCorrigendum) return true;
        if (item.closingDate && known.closing_date) {
          const delta = Math.abs(new Date(item.closingDate).getTime() - new Date(known.closing_date).getTime());
          return !Number.isFinite(delta) || delta > 60_000;
        }
        return Boolean(item.closingDate) !== Boolean(known.closing_date);
      })
      .slice(0, 8);

    // Bounded concurrency of 3 for new/amended Pakistan notices so full Scope enters track & semantic matching immediately.
    const queue = [...targetsToEnrich];
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        if (!item) break;
        try {
          const detailRes = await fetchHtmlSmart(item.directUrl, portal.sessionCookies, 15000);
          const detail = parseUndpDetailHtml(detailRes.html, portal);
          if (!detail) continue;

          if (detail.description && detail.description.length > (item.description?.length || 0)) {
            item.description = detail.description;
          }
          if (detail.closingDate && !item.closingDate) {
            item.closingDate = detail.closingDate;
          }
          if (detail.revision) {
            item.isCorrigendum = true;
          }
          if (detail.directAttachments.length > 0) {
            item.attachmentUrls = Array.from(new Set([...(item.attachmentUrls || []), ...detail.directAttachments]));
          }
        } catch {
          // Graceful fallback: keep row-level metadata extracted from index.cfm
        }
      }
    });
    await Promise.all(workers);

    return { items, hitlRequired: false, pagesScanned: 1 };
  },

  async enrichDetail(ctx) {
    const { tender, portal } = ctx;
    if (!tender.direct_url || !tender.direct_url.startsWith('http') || isDirectDocumentUrl(tender.direct_url)) {
      return { handled: true, checked: false, discoveredUrls: [] };
    }

    const html = await ctx.fetchHtml(tender.direct_url);
    const $ = cheerio.load(html);
    if (detectHtmlAccessBlock($, html, portal)) {
      return { handled: true, checked: false, discoveredUrls: [] };
    }
    const detail = parseUndpDetailHtml(html, portal);
    if (!detail) {
      return { handled: true, checked: true, discoveredUrls: [] };
    }

    const fieldUpdates: AdapterFieldUpdates = {};
    if (
      detail.description &&
      (ctx.forceRefresh || !tender.description || detail.description.length > tender.description.length + 20)
    ) {
      fieldUpdates.description = detail.description;
    }
    if (ctx.forceRefresh || !tender.bid_brief) {
      fieldUpdates.bid_brief = detail.bidBrief;
    }
    if (detail.isPakistan && (!tender.location || tender.location === 'Not Specified')) {
      fieldUpdates.location = 'Pakistan';
    }
    if (detail.closingDate && !tender.closing_date) {
      fieldUpdates.closing_date = detail.closingDate;
      fieldUpdates.closing_date_formatted = formatClosingDate(detail.closingDate);
    }

    let sharepointUrls: string[] = [];
    if (
      (ctx.existingDossierCount === 0 || ctx.forceRefresh) &&
      (detail.sharepointAllItemsUrl || detail.sharepointBootstrapUrl) &&
      (ctx.usingRealTransport ?? isUsingRealFetchTransport())
    ) {
      sharepointUrls = await discoverUndpSharepointFiles({
        allItemsUrl: detail.sharepointAllItemsUrl,
        shareBootstrapUrl: detail.sharepointBootstrapUrl,
        negotiationNumber: detail.referenceNo || tender.reference_no
      });
    }

    const discoveredUrls = Array.from(new Set([...detail.directAttachments, ...sharepointUrls]));

    return {
      handled: true,
      checked: true,
      fieldUpdates: Object.keys(fieldUpdates).length > 0 ? fieldUpdates : undefined,
      extractedText: detail.extractedText || undefined,
      detailText: detail.extractedText || undefined,
      discoveredUrls
    };
  }
};
