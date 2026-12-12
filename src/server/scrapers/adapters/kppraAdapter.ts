import { KP_EPADS, extractSppraPublishedDocId, fetchSppraPublishedDocuments } from '../../services/sppraClient.js';
import { asErrorLike } from '../../../shared/errors.js';
import { scrapeKpPortal } from '../kpApi.js';
import { scrapeSppraPortal } from '../sppraApi.js';
import type { PortalAdapter } from './types.js';

/**
 * KP tenders live on EPADS (portalkp.eprocure.gov.pk, office KPK-PPRA-Dev), which lists them oldest
 * deadline first, so the open ones sit on the last pages. The older kp.gov.pk feed is still read and
 * merged; its failure never fails the scan, and page counts come from EPADS.
 */
export const kppraAdapter: PortalAdapter = {
  portalIds: ['kppra'],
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
      legacyItems = legacy.items;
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
