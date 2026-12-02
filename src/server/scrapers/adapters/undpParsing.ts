import type { AnyNode } from 'domhandler';
import * as cheerio from 'cheerio';
import { isDirectDocumentUrl } from '../../../shared/documentUtils.js';
import type { BidBrief } from '../../../shared/types.js';
import { formatClosingDate, parseUndpDateString, parseUndpPublishDate } from '../../domain/dateParser.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { resolvePortalUrl } from '../parserHelpers.js';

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
