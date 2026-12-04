import type { AnyNode } from 'domhandler';
import * as cheerio from 'cheerio';
import type { Tender } from '../../../shared/types.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { collectRowAttachments, isGenericListingUrl, ScrapeResult } from '../parserHelpers.js';
import type { PortalWithSession } from './types.js';

/**
 * Checks whether HTML represents a hard Cloudflare / FortiWeb WAF block page
 * (not an interactive Turnstile / JS verification challenge).
 */
export function isHardWafBlockHtml(html: string): boolean {
  return (
    html.includes('Attention Required! | Cloudflare') ||
    /Why have I been blocked\?|Cloudflare Ray ID:[\s\S]{0,200}blocked/i.test(html) ||
    /Web Page Blocked!|Attack ID:\s*\d+|FortiWeb|The page cannot be displayed\.\s*Please contact the administrator/i.test(
      html
    )
  );
}

/**
 * Detects Cloudflare / FortiWeb / Gov WAF challenges, CAPTCHA blocks, or login walls
 * before deterministic portal DOM parsers run.
 */
export function detectHtmlAccessBlock(
  $: cheerio.CheerioAPI,
  html: string,
  portal: PortalWithSession
): ScrapeResult | null {
  const hasInteractiveCfChallenge =
    $('iframe[src*="challenges.cloudflare.com"], #cf-browser-verification').length > 0 ||
    html.includes('cf-browser-verification') ||
    html.includes('challenges.cloudflare.com') ||
    html.includes('Just a moment...');

  if (!hasInteractiveCfChallenge && isHardWafBlockHtml(html)) {
    return { items: [], hitlRequired: false, wafBlocked: true };
  }

  // Interactive Cloudflare / Turnstile challenge checks (Bug B4)
  if (hasInteractiveCfChallenge) {
    return { items: [], hitlRequired: true };
  }

  // Unmounted SearchStax SPA shell behind Cloudflare (assets/XHR blocked before React renders results)
  if (
    portal.accessMode === 'cloudflare' &&
    $('#site-search.searchstax-site-search').length > 0 &&
    $('.searchstax-search-result, .searchstax-tender-result, .search-feedback-container').length === 0
  ) {
    return { items: [], hitlRequired: true };
  }

  // Generic CAPTCHA check only triggers on small challenge pages without content (prevents false-positives on WP footer widgets)
  if (
    $('iframe[src*="cloudflare"], #captcha, input[name*="captcha"]').length > 0 &&
    html.length < 50000 &&
    !$('table, .tender-card, .package-title, .inner-advertisement-listing-box, a[href*=".pdf"]').length
  ) {
    return { items: [], hitlRequired: true };
  }

  // Check for login forms or credentials requirement (Bug B5)
  if (
    portal.accessMode === 'login_required' &&
    !portal.sessionCookies &&
    $('a[href*="login.php"], a[href*="/login"]').length > 0 &&
    !$('.tender-item, .procurement-item').length
  ) {
    return { items: [], hitlRequired: true, isLoginRequired: true };
  }
  const hasLoginForm =
    $('input[type="password"]').length > 0 ||
    /login to continue|enter credentials|sign in to access|session expired/i.test(html);
  if (
    hasLoginForm &&
    !$('table, .tender-row, .notice-item, .procurement-item, .tender-card, .package-title, .tender-item').length
  ) {
    return { items: [], hitlRequired: true, isLoginRequired: true };
  }

  return null;
}

/**
 * Locates the matching row or card container for a tender when its direct_url points at a shared listing page.
 */
export function findListingRowContainer($: cheerio.CheerioAPI, tender: Tender): cheerio.Cheerio<AnyNode> | null {
  let matchingContainer: cheerio.Cheerio<AnyNode> | null = null;
  $('tr, .job-post-item, .tender-card, .card, article').each((_, el) => {
    const hasNestedRow = $(el).find('tr, .job-post-item, .tender-card').length > 0;
    if (hasNestedRow) return;
    const text = $(el).text();
    if (
      (tender.reference_no && text.includes(tender.reference_no)) ||
      (tender.title && text.toLowerCase().includes(tender.title.toLowerCase().slice(0, 30)))
    ) {
      matchingContainer = $(el);
      return false;
    }
  });
  return matchingContainer;
}

/**
 * Extracts attachment URLs and clean body/row text from a detail or listing HTML page,
 * guarding against whole-body attachment scraping when the tender's URL is a generic listing page.
 */
export function extractHtmlDetailTargets(
  html: string,
  tender: Tender,
  portal: PortalDefinition
): { found: boolean; isListing: boolean; detailText: string; discoveredUrls: string[] } {
  const isListing = isGenericListingUrl(tender.direct_url, portal);
  const $ = cheerio.load(html);
  $(
    'script, style, nav, header, footer, select, option, form:not(#aspnetForm):not(#form1), .job-search, .search-form, .filter-bar, aside'
  ).remove();

  const targetEl: AnyNode | null | undefined = isListing
    ? (findListingRowContainer($, tender)?.get(0) ?? null)
    : $('body').get(0);
  if (!targetEl) {
    return { found: false, isListing, detailText: '', discoveredUrls: [] };
  }

  const detailText = (isListing ? $(targetEl) : $('main, article, .content, .card, .package-details, body').first())
    .text()
    .replace(/\s+/g, ' ')
    .trim();
  const discoveredUrls = collectRowAttachments($, targetEl, portal);
  return { found: true, isListing, detailText, discoveredUrls };
}
