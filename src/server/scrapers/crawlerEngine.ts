import { runWithConcurrency } from './concurrency.js';
import { prepareActiveTracks } from '../domain/trackMatcher.js';
import {
  getMatchTracks,
  getPortalById,
  updatePortalHealth,
  getPortalHealthList,
  getPortalAuthCredentials,
  setAppSetting
} from '../db/index.js';
import { ScanRunLog } from './scanRunLog.js';
import { PORTAL_DEFINITIONS, PortalDefinition } from '../domain/portalList.js';
import { getHumanJitterDelay } from './baseScraper.js';
import { ScanStatus, ScraperErrorCode, ScanDepth, DomainTrack, DocumentQueueStatus } from '../../shared/types.js';
import { beginScanBudget, endScanBudget, getActiveScanBudget } from '../services/ingestBudget.js';
import { defaultNetworkMonitor, type NetworkMonitor } from '../services/networkMonitor.js';
import { getCrawlerPorts, type CrawlerPorts } from './crawlerDeps.js';
import { ScanStateStore, scanState, type ProgressListener } from './scanState.js';
import { processAndSaveTender } from './ingestPipeline.js';
import { scrapePortal } from './portalScrape.js';
import { type PlaywrightManager } from './playwrightEngine.js';
import { asErrorLike, errorFields } from '../../shared/errors.js';

// ===========================================================================
// Re-exports for backward compatibility across active callers and tests
// ===========================================================================
export { parseDateString, formatClosingDate, extractDatesFromText } from '../domain/dateParser.js';

export { fetchHtmlWithMetadata, fetchHtmlWithTolerantAgent } from './htmlFetcher.js';

export {
  getCrawlerPorts,
  configureCrawlerPorts,
  resetCrawlerPorts,
  isUsingRealFetchTransport,
  fetchHtmlSmart,
  postFormSmart,
  type CrawlerPorts
} from './crawlerDeps.js';

export { ScanStateStore, scanState, type ScanProgressEventType, type ProgressListener } from './scanState.js';

export {
  type RawScrapedItem,
  type ScrapeResult,
  isNonBidEvaluationOrPlanTitle,
  extractRefFromText,
  isGenericListingUrl,
  isNavigationRow,
  sanitizeScrapedItems,
  collectRowAttachments,
  parsePortalHtml,
  compactHtmlForAiExtraction,
  hasEmptyTenderTableState,
  hasProcurementSignals,
  buildAspNetPostBackBody
} from './portalParsers.js';

export { matchTracks } from '../domain/trackMatcher.js';

export { readCachedDossier, fetchDocumentsForTender, analyzeTenderById } from './tenderAnalysis.js';
export { runWithConcurrency };

export { orderDocumentCandidates, processAndSaveTender } from './ingestPipeline.js';

export { scrapePortal } from './portalScrape.js';

export {
  scoreCandidateTenderLinks,
  sanitizeBaseOrigin,
  shouldTriggerAutoHeal,
  isAllowedPortalDomain,
  isValidHealedTendersUrl,
  hasVerifiedTenderYield,
  healPortalConnection
} from './healer.js';

// ===========================================================================
// Scan State & Progress Broadcasting
// ===========================================================================

export function addProgressListener(listener: ProgressListener) {
  return scanState.subscribe(listener);
}

export function removeProgressListener(listener: ProgressListener) {
  scanState.unsubscribe(listener);
}

export function mergeLiveDocQueueStatus(docQueue: DocumentQueueStatus): DocumentQueueStatus {
  return scanState.mergeLiveDocQueueStatus(docQueue);
}

export function updateDocQueueStatus(docQueue: DocumentQueueStatus, options?: { documentsUpdated?: boolean }): void {
  scanState.updateDocQueueStatus(docQueue, options);
}

export function refreshLiveDocQueueStatus(options?: { documentsUpdated?: boolean }): void {
  scanState.refreshLiveDocQueueStatus(options);
}

/**
 * Builds merged portal list combining SQLite overrides with base defaults
 */
export function getActivePortalsList(targetPortalId?: string): PortalDefinition[] {
  const dbPortals = getPortalHealthList();
  const canonicalMap = new Map<string, PortalDefinition>(PORTAL_DEFINITIONS.map(def => [def.id, def]));

  let list: PortalDefinition[];
  if (dbPortals.length > 0) {
    list = dbPortals.map(dbP => {
      const def = canonicalMap.get(dbP.portal_id);
      return {
        id: dbP.portal_id,
        name: dbP.portal_name || def?.name || dbP.portal_id,
        category: (dbP.category as PortalDefinition['category']) || def?.category || 'Federal/Regional',
        tier: (dbP.tier as PortalDefinition['tier']) || def?.tier || 'http',
        baseUrl: dbP.base_url || def?.baseUrl || '',
        tendersUrl: dbP.tenders_url || def?.tendersUrl || '',
        loginUrl: dbP.login_url || def?.loginUrl,
        accessMode: (dbP.access_mode as PortalDefinition['accessMode']) || def?.accessMode || 'public',
        verifiedStatus: dbP.verified_status || def?.verifiedStatus || 'Active',
        sessionCookies: getPortalAuthCredentials(dbP.portal_id)?.cookies || undefined,
        description: def?.description || '',
        defaultKeywords: def?.defaultKeywords ? [...def.defaultKeywords] : [],
        pagination: def?.pagination ? { ...def.pagination } : undefined
      };
    });
  } else {
    list = PORTAL_DEFINITIONS.map(p => ({
      ...p,
      defaultKeywords: [...p.defaultKeywords],
      pagination: p.pagination ? { ...p.pagination } : undefined
    }));
  }

  if (targetPortalId) {
    list = list.filter(p => p.id === targetPortalId);
  }

  return list;
}

export const HTTP_PORTAL_CONCURRENCY = 3;
export const PLAYWRIGHT_PORTAL_CONCURRENCY = 1;

export const STATUTORY_PORTAL_IDS = new Set([
  'epms_ppra',
  'punjab_eproc',
  'sppra',
  'bppra',
  'kppra',
  'gilgit',
  'ajk_ppra'
]);

export function isStatutoryPortal(portal: Pick<PortalDefinition, 'id' | 'category'>): boolean {
  return portal.category === 'Regulatory' || STATUTORY_PORTAL_IDS.has(portal.id);
}

/**
 * Classifies an uncaught scraper failure into a compact diagnostic category for portal_health.last_error_code.
 */
export function classifyScraperError(caught: unknown): ScraperErrorCode {
  const err = errorFields(caught);
  const status = Number(err.statusCode ?? err.status ?? 0);
  const msg = `${err.code ?? ''} ${err.name ?? ''} ${err.message ?? caught ?? ''}`;

  if (/\b(timeout|timed out|ETIMEDOUT|ESOCKETTIMEDOUT|AbortError)\b/i.test(msg)) {
    return 'TIMEOUT';
  }
  if (/ssl|tls|CERT_|ERR_TLS|wrong version number|unable to verify|self[- ]signed|handshake/i.test(msg)) {
    return 'TLS_ERROR';
  }
  if (
    /waf_blocked|attention required!\s*\|\s*cloudflare|why have i been blocked|web page blocked|fortiweb/i.test(msg)
  ) {
    return 'WAF_BLOCKED';
  }
  if (/cloudflare|turnstile|captcha|just a moment|verification challenge/i.test(msg)) {
    return 'CLOUDFLARE_HITL';
  }
  if (/login|unauthorized|credentials|authentication required/i.test(msg)) {
    return 'LOGIN_REQUIRED';
  }
  if ((status >= 400 && status < 600) || /\b(?:HTTP|status(?: code)?)\s*[45]\d{2}\b/i.test(msg)) {
    return 'HTTP_4XX_5XX';
  }
  if (/parse|selector|empty|0 tenders/i.test(msg)) {
    return 'PARSE_EMPTY';
  }
  return 'NETWORK_UNREACHABLE';
}

async function scanSinglePortal(
  portal: PortalDefinition,
  activeTracks: DomainTrack[],
  depth: ScanDepth,
  activeSet: Set<string>,
  totalPortals: number,
  options: {
    degradedMode?: boolean;
    scanState: ScanStateStore;
    ports: CrawlerPorts;
    networkMonitor: NetworkMonitor;
    playwright?: PlaywrightManager;
  }
): Promise<'ok' | 'network_error' | 'other_error'> {
  const activeScanState = options.scanState;
  activeSet.add(portal.name);
  activeScanState.setActivePortals(Array.from(activeSet));
  updatePortalHealth(portal.id, { status: 'scanning' });
  const runLog = new ScanRunLog(portal.id);

  try {
    const scrapeResult = await scrapePortal(portal, {
      depth,
      degradedMode: options.degradedMode,
      ports: options.ports,
      playwright: options.playwright
    });

    if (scrapeResult.hitlRequired) {
      runLog.setOutcome('hitl', scrapeResult.isLoginRequired ? 'LOGIN_REQUIRED' : 'CLOUDFLARE_HITL');
      updatePortalHealth(portal.id, {
        status: 'hitl_required',
        last_scan_at: new Date().toISOString(),
        last_error_code: scrapeResult.isLoginRequired ? 'LOGIN_REQUIRED' : 'CLOUDFLARE_HITL',
        last_error_message: scrapeResult.isLoginRequired
          ? 'Login credentials or active session required'
          : 'Verification challenge detected (Cloudflare Turnstile or CAPTCHA)'
      });
    } else if (scrapeResult.wafBlocked) {
      runLog.setOutcome('blocked', 'WAF_BLOCKED');
      updatePortalHealth(portal.id, {
        status: 'error',
        last_scan_at: new Date().toISOString(),
        last_items_found: 0,
        last_error_code: 'WAF_BLOCKED',
        last_error_message:
          'Firewall blocked automated access (Cloudflare/WAF 403) — open portal in your regular browser'
      });
    } else {
      const rawItems = scrapeResult.items;
      let itemsMatched = 0;
      const budgetNow = getActiveScanBudget();
      if (budgetNow) {
        activeScanState.recordBudgetCounts(budgetNow.documentsDeferred, budgetNow.visionDeferred);
      }

      for (const item of rawItems) {
        try {
          const result = await processAndSaveTender(item, portal, activeTracks, {
            ports: options.ports,
            networkMonitor: options.networkMonitor
          });
          activeScanState.recordTenderResult(result);
          runLog.countTender(result);
          if (result.matched) itemsMatched++;
        } catch (itemErrCaught) {
          const itemErr = asErrorLike(itemErrCaught);
          console.warn(`[Crawler] Failed saving item from ${portal.id}:`, itemErr.message);
        }
      }

      // Consecutive zero yields tracks raw items count (website structure/selector failure), not keyword match rate
      const health = getPortalById(portal.id);
      const currentZeros = health?.consecutive_zero_yields || 0;
      // Items rescued by the AI list fallback still count as a selector miss, so a changed layout
      // reaches selector_broken instead of costing an AI call per scan unnoticed (SCR-4).
      const selectorMiss = rawItems.length === 0 || Boolean(scrapeResult.usedAiFallback);
      const newZeros = selectorMiss ? currentZeros + 1 : 0;
      runLog.finishScrape(scrapeResult, selectorMiss);
      const nextStatus = newZeros >= 3 ? 'selector_broken' : 'online';

      const nowIso = new Date().toISOString();
      updatePortalHealth(portal.id, {
        status: nextStatus,
        last_scan_at: nowIso,
        last_success_at: nowIso,
        last_items_found: itemsMatched,
        consecutive_zero_yields: newZeros,
        pages_scanned: scrapeResult.pagesScanned || 1,
        pages_available: scrapeResult.pagesAvailable ?? null,
        last_error_code: selectorMiss ? 'PARSE_EMPTY' : null,
        last_error_message:
          scrapeResult.usedAiFallback && rawItems.length > 0
            ? 'Page layout not recognised: tenders were read by the AI fallback; check the portal selectors'
            : rawItems.length === 0
              ? '0 tenders found on page — check website URL manually if active tenders are expected'
              : null
      });
    }
    return 'ok';
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.error(`[Crawler] Error scanning portal ${portal.id}:`, err.message || err);
    const errorCode = classifyScraperError(err);
    runLog.setOutcome('error', errorCode);
    updatePortalHealth(portal.id, {
      status: 'error',
      last_scan_at: new Date().toISOString(),
      last_items_found: 0,
      last_error_code: errorCode,
      last_error_message: err.message || 'Scrape connection failure'
    });
    return errorCode === 'TIMEOUT' || errorCode === 'NETWORK_UNREACHABLE' ? 'network_error' : 'other_error';
  } finally {
    runLog.save();
    activeSet.delete(portal.name);
    activeScanState.completePortal(totalPortals, Array.from(activeSet));
  }
}

/**
 * Executes a full scan across all active portals or a single target portal.
 * Multi-portal scans run HTTP portals concurrently (up to HTTP_PORTAL_CONCURRENCY)
 * and Playwright portals sequentially (PLAYWRIGHT_PORTAL_CONCURRENCY) for stability.
 */
export async function startCrawlerScan(
  targetPortalId?: string,
  awaitCompletion: boolean = false,
  options?: {
    depth?: ScanDepth;
    forceOnDegraded?: boolean;
    scanState?: ScanStateStore;
    ports?: CrawlerPorts;
    networkMonitor?: NetworkMonitor;
    playwright?: PlaywrightManager;
  }
): Promise<ScanStatus> {
  const activeScanState = options?.scanState ?? scanState;
  const activePorts = options?.ports ?? getCrawlerPorts();
  const activeNetworkMonitor = options?.networkMonitor ?? defaultNetworkMonitor;

  if (!activeScanState.tryAcquireStart()) {
    return activeScanState.getSnapshot();
  }

  let depth: ScanDepth;
  let degradedMode: boolean;
  let effectiveHttpConcurrency: number;
  let portalsToScan: PortalDefinition[];
  try {
    depth = options?.depth === 'deep' ? 'deep' : 'quick';
    const net = await activeNetworkMonitor.checkHealth();

    if (!activeNetworkMonitor.canRunLightTask(net)) {
      if (!targetPortalId && depth === 'deep') {
        activeNetworkMonitor.setDeepScanPending(true);
      }
      return activeScanState.pauseScan(net.reason || 'No internet connection detected — scan paused');
    }

    if (
      !activeNetworkMonitor.canRunHeavyTask(net) &&
      !targetPortalId &&
      depth === 'deep' &&
      !options?.forceOnDegraded
    ) {
      activeNetworkMonitor.setDeepScanPending(true);
      return activeScanState.pauseScan(
        'Slow network detected — deep scan held until connection is healthy (Quick Scan remains available)'
      );
    }

    degradedMode = !activeNetworkMonitor.canRunHeavyTask(net);
    effectiveHttpConcurrency = degradedMode ? 1 : HTTP_PORTAL_CONCURRENCY;
    const allPortals = getActivePortalsList(targetPortalId);
    // In automated full scans, skip offline_broken portals unless explicitly triggered individually
    portalsToScan = targetPortalId ? allPortals : allPortals.filter(p => p.accessMode !== 'offline_broken');

    activeScanState.beginScan({ depth, totalPortals: portalsToScan.length });
  } finally {
    activeScanState.releaseStartLock();
  }

  const scanExecution = async (): Promise<ScanStatus> => {
    // Per-scan document budget: time for upfront fetches and a Gemini Vision call cap (docs/13 §3.2).
    beginScanBudget();
    const activeSet = new Set<string>();
    let succeededPortals = 0;
    let networkFailedPortals = 0;
    let finalStatus: ScanStatus;
    try {
      // Track vectors are prepared once per scan, not once per listing (SCR-8).
      const activeTracks = prepareActiveTracks(getMatchTracks());
      const total = portalsToScan.length;

      if (portalsToScan.length <= 1) {
        for (const portal of portalsToScan) {
          const outcome = await scanSinglePortal(portal, activeTracks, depth, activeSet, total, {
            degradedMode,
            scanState: activeScanState,
            ports: activePorts,
            networkMonitor: activeNetworkMonitor,
            playwright: options?.playwright
          });
          if (outcome === 'ok') succeededPortals++;
          else if (outcome === 'network_error') networkFailedPortals++;
        }
      } else {
        const runPortalPhase = async (phasePortals: typeof portalsToScan) => {
          const httpPortals = phasePortals.filter(p => p.tier !== 'playwright');
          const pwPortals = phasePortals.filter(p => p.tier === 'playwright');

          await Promise.all([
            runWithConcurrency(httpPortals, effectiveHttpConcurrency, async portal => {
              const outcome = await scanSinglePortal(portal, activeTracks, depth, activeSet, total, {
                degradedMode,
                scanState: activeScanState,
                ports: activePorts,
                networkMonitor: activeNetworkMonitor,
                playwright: options?.playwright
              });
              if (outcome === 'ok') succeededPortals++;
              else if (outcome === 'network_error') networkFailedPortals++;
              await activePorts.sleep(getHumanJitterDelay(500, 1200));
            }),
            runWithConcurrency(pwPortals, PLAYWRIGHT_PORTAL_CONCURRENCY, async portal => {
              const outcome = await scanSinglePortal(portal, activeTracks, depth, activeSet, total, {
                degradedMode,
                scanState: activeScanState,
                ports: activePorts,
                networkMonitor: activeNetworkMonitor,
                playwright: options?.playwright
              });
              if (outcome === 'ok') succeededPortals++;
              else if (outcome === 'network_error') networkFailedPortals++;
              await activePorts.sleep(getHumanJitterDelay(500, 1200));
            })
          ]);
        };

        // Two-Phase Scan Execution: Phase 1 (Statutory Backbone) completes before Phase 2 (Individual Agencies)
        const phase1Statutory = portalsToScan.filter(p => isStatutoryPortal(p));
        const phase2Agencies = portalsToScan.filter(p => !isStatutoryPortal(p));

        if (phase1Statutory.length > 0) {
          await runPortalPhase(phase1Statutory);
        }
        if (phase2Agencies.length > 0) {
          await runPortalPhase(phase2Agencies);
        }
      }
    } finally {
      const budget = endScanBudget();
      const timestamp = new Date().toISOString();
      let pausedReason: string | null | undefined;
      if (!targetPortalId) {
        const allFailedFromNetwork =
          portalsToScan.length > 0 && succeededPortals === 0 && networkFailedPortals >= portalsToScan.length;
        if (!allFailedFromNetwork) {
          setAppSetting('last_full_scan_at', timestamp);
          if (depth === 'deep') {
            setAppSetting('last_deep_scan_at', timestamp);
            if (succeededPortals > 0) {
              activeNetworkMonitor.setDeepScanPending(false);
            }
          }
        } else {
          pausedReason = 'All portals timed out or unreachable — catch-up scan will retry when network recovers';
          if (depth === 'deep') {
            activeNetworkMonitor.setDeepScanPending(true);
          }
        }
      }
      finalStatus = activeScanState.finishScan({
        documentsDeferred: budget?.documentsDeferred ?? 0,
        visionDeferred: budget?.visionDeferred ?? 0,
        timestamp,
        pausedReason
      });
    }
    return finalStatus;
  };

  if (awaitCompletion) {
    return await scanExecution();
  } else {
    scanExecution().catch(err => console.error('[Crawler] Background scan error:', err));
    return activeScanState.getSnapshot();
  }
}
