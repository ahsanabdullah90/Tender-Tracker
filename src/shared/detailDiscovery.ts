import { isDirectDocumentUrl } from './documentUtils.js';

function isHttpUrl(url?: string | null): url is string {
  return Boolean(url && /^https?:\/\//i.test(url));
}

export function isEpmsDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (/epms\.ppra\.gov\.pk\/public\/tenders\/tender-details\//i.test(url)) return true;
  return portalId === 'epms_ppra' && /\/tender-details\//i.test(url);
}

export function isFdeDetailDiscoveryUrl(url: string): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return (
    /fde\.gov\.pk\/download\/[^/?#]+/i.test(url) && !/\/download-category\//i.test(url) && !/[?&]wpdmdl=\d+/i.test(url)
  );
}

export function isBppraDetailDiscoveryUrl(url: string): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return /bpptwo\.vdc\.services:9446\/+Reports\/.+[?&]id=\d+/i.test(url);
}

/**
 * Federal EPADS tender page (`epads.gov.pk/opportunities/federal/procurements/<id>`). The listing row has
 * no files; the page embeds the bidding-document (`sbd`) page that links the bidding document and annexures.
 */
export function isEpadsFederalDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (portalId && portalId !== 'epads_federal') return false;
  return /^https?:\/\/(?:www\.)?epads\.gov\.pk\/opportunities\/federal\/procurements\/\d+\/?(?:[?#].*)?$/i.test(url);
}

const BRIGHTSPYRE_NON_DETAIL_SLUGS = /^(?:search|category|categories|alert|alerts|saved|applied|post|create)$/i;

export function isBrightspyreDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (portalId !== 'brightspyre' && !/brightspyre\.com/i.test(url)) return false;
  try {
    const { pathname } = new URL(url);
    const match = pathname.match(/^\/jobs\/([a-z0-9_-]{4,})\/?$/i);
    if (!match) return false;
    return !BRIGHTSPYRE_NON_DETAIL_SLUGS.test(match[1]);
  } catch {
    return false;
  }
}

export function isTenderServicesDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return (portalId === 'tender_services' || /tenderservice\.pk/i.test(url)) && /\/\d+\//i.test(url);
}

export function isUndpDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (
    /procurement-notices\.undp\.org\/view_(?:negotiation|notice)\.cfm\?(?:.*&)?(?:nego_id|notice_id)=\d+/i.test(url)
  ) {
    return true;
  }
  return portalId === 'undp' && /\/view_(?:negotiation|notice)\.cfm/i.test(url);
}

export function isWorldBankDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (/projects\.worldbank\.org\/.*\/procurement-detail\/OP\d+/i.test(url)) {
    return true;
  }
  return portalId === 'worldbank' && /\/procurement-detail\/[A-Z0-9]+/i.test(url);
}

export function isUngmDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (/\/Public\/Notice\/DownloadDocument\b/i.test(url)) return false;
  if (/ungm\.org\/Public\/Notice\/\d+/i.test(url)) return true;
  return portalId === 'ungm' && /\/Public\/Notice\/\d+/i.test(url);
}

export function isSppraDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return (portalId === 'sppra' || portalId === 'kppra' || /eprocure\.gov\.pk/i.test(url)) && /[?&]pdid=\d+/i.test(url);
}

export function isGbppraDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  return (portalId === 'gilgit' || /gbppra\.gov\.pk/i.test(url)) && /\/procurementdetails\//i.test(url);
}

export function isKpTevtaDetailDiscoveryUrl(url: string, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'kptevta.gov.pk' && host !== 'www.kptevta.gov.pk' && portalId !== 'kptevta') {
      return false;
    }
    const pathname = parsed.pathname.toLowerCase();
    if (!pathname || pathname === '/') return false;
    if (
      /^\/(?:category|tenders|procurement-section|downloads|author|page|wp-content|wp-json)(?:\/|$)/i.test(pathname)
    ) {
      return false;
    }
    return pathname.length > 1;
  } catch {
    return false;
  }
}

/**
 * Dedicated tender detail pages whose listing row omits downloadable PDF/attachment links,
 * so the background worker or Inbox detail view must inspect the detail page HTML once to discover them.
 * Generic listing URLs and unrelated sites are excluded so tests and non-document links stay untouched.
 */
export function isDetailPageDiscoveryUrl(url?: string | null, portalId?: string | null): boolean {
  if (!isHttpUrl(url) || isDirectDocumentUrl(url)) return false;
  if (isEpmsDetailDiscoveryUrl(url, portalId)) return true;
  if (isFdeDetailDiscoveryUrl(url)) return true;
  if (portalId === 'bppra' && isBppraDetailDiscoveryUrl(url)) return true;
  if (isEpadsFederalDetailDiscoveryUrl(url, portalId)) return true;
  if (isBrightspyreDetailDiscoveryUrl(url, portalId)) return true;
  if (isTenderServicesDetailDiscoveryUrl(url, portalId)) return true;
  if (isUndpDetailDiscoveryUrl(url, portalId)) return true;
  if (isWorldBankDetailDiscoveryUrl(url, portalId)) return true;
  if (isUngmDetailDiscoveryUrl(url, portalId)) return true;
  if (isSppraDetailDiscoveryUrl(url, portalId)) return true;
  if (isGbppraDetailDiscoveryUrl(url, portalId)) return true;
  if (isKpTevtaDetailDiscoveryUrl(url, portalId)) return true;
  return false;
}
