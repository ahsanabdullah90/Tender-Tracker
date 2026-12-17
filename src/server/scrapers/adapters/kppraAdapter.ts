import { KP_EPADS, extractSppraPublishedDocId, fetchSppraPublishedDocuments } from '../../services/sppraClient.js';
import { calculateStringSimilarity, titlesAreDistinguishable } from '../../services/deduplicator.js';
import { asErrorLike } from '../../../shared/errors.js';
import { getPktDateKey } from '../../../shared/pktDate.js';
import { isSppraDetailDiscoveryUrl } from '../../domain/detailDiscovery.js';
import { scrapeKpPortal } from '../kpApi.js';
import type { RawScrapedItem } from '../parserHelpers.js';
import { scrapeSppraPortal } from '../sppraApi.js';
import type { PortalAdapter } from './types.js';

/**
 * Drops `kp.gov.pk` legacy listings that duplicate a `KP_EPADS` record (same PKT closing day or
 * undated with >= 0.90 title similarity, Dice >= 0.85, and no differing Lot/Package).
 */
export function deduplicateKpLegacyAgainstEpads(
  epadsItems: readonly RawScrapedItem[],
  legacyItems: readonly RawScrapedItem[]
): RawScrapedItem[] {
  if (epadsItems.length === 0 || legacyItems.length === 0) return [...legacyItems];
  return legacyItems.filter(legacy => {
    const legacyDay = legacy.closingDate ? getPktDateKey(legacy.closingDate) : null;
    return !epadsItems.some(epads => {
      if (titlesAreDistinguishable(epads.title, legacy.title)) return false;
      const sim = calculateStringSimilarity(epads.title, legacy.title);
      if (sim < 0.85) return false;
      const epadsDay = epads.closingDate ? getPktDateKey(epads.closingDate) : null;
      if (epadsDay && legacyDay) return epadsDay === legacyDay;
      return sim >= 0.9;
    });
  });
}

/**
 * KP tenders live on EPADS (portalkp.eprocure.gov.pk, office KPK-PPRA-Dev), which lists them oldest
 * deadline first, so the open ones sit on the last pages. The older kp.gov.pk feed is still read and
 * merged; its failure never fails the scan, and page counts come from EPADS.
 */
export const kppraAdapter: PortalAdapter = {
  portalIds: ['kppra'],
  isDetailDiscoveryUrl: (url: string) => isSppraDetailDiscoveryUrl(url, 'kppra'),
  async scrapeListings(portal, ctx) {
    const timeoutMs = ctx.degradedMode ? 45000 : 20000;
    const epads = await scrapeSppraPortal(portal, {
      depth: ctx.depth,
      timeoutMs,
      env: KP_EPADS
    });
    let legacyItems: typeof epads.items = [];
    try {
      const legacy = await scrapeKpPortal(portal, { depth: ctx.depth, knownMap: ctx.getKnownMap(), timeoutMs });
      legacyItems = deduplicateKpLegacyAgainstEpads(epads.items, legacy.items);
    } catch (errCaught) {
      console.warn(`[KPPRA] kp.gov.pk feed skipped: ${asErrorLike(errCaught)?.message || errCaught}`);
    }
    return { ...epads, items: [...epads.items, ...legacyItems] };
  },
  async enrichDetail(ctx) {
    const pdid = extractSppraPublishedDocId(ctx.tender.direct_url);
    if (!pdid || !(ctx.existingDossierCount < 2 || ctx.forceRefresh)) {
      return { handled: true, checked: false, discoveredUrls: [] };
    }
    const discoveredUrls = await fetchSppraPublishedDocuments(
      pdid,
      15000,
      undefined,
      KP_EPADS,
      ctx.tender.publish_date
    );
    return { handled: true, checked: true, discoveredUrls };
  }
};
