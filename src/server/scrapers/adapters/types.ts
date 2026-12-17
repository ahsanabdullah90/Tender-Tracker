import type * as cheerio from 'cheerio';
import type { DocType, ScanDepth, Tender } from '../../../shared/types.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import type { RawScrapedItem, ScrapeResult } from '../parserHelpers.js';
import type { KnownTenderStopEntry } from '../scraperUtils.js';

export type PortalWithSession = PortalDefinition & { sessionCookies?: string };

interface AdapterScrapeContext {
  depth: ScanDepth;
  degradedMode: boolean;
  usingRealTransport: boolean;
  signal?: AbortSignal;
  getKnownMap: () => Map<string, KnownTenderStopEntry> | null;
}

export interface HtmlParseMatchResult {
  matched: boolean;
  items: RawScrapedItem[];
  stopOnEmpty?: boolean;
  sanitize?: boolean;
}

export interface AdapterDetailContext {
  tender: Tender;
  portal: PortalDefinition;
  existingDossierCount: number;
  forceRefresh: boolean;
  usingRealTransport?: boolean;
  fetchHtml: (url: string) => Promise<string>;
}

export type AdapterFieldUpdates = Partial<
  Pick<
    Tender,
    | 'title'
    | 'organization'
    | 'reference_no'
    | 'closing_date'
    | 'closing_date_formatted'
    | 'estimated_value'
    | 'description'
    | 'direct_url'
    | 'location'
    | 'has_corrigendum'
    | 'bid_brief'
  >
>;

export interface DetailEnrichmentResult {
  handled: boolean;
  checked?: boolean;
  fieldUpdates?: AdapterFieldUpdates;
  extractedText?: string;
  discoveredUrls?: string[];
  detailText?: string;
  portalNotice?: {
    text: string;
    originalUrl?: string;
    label?: string;
    docType?: DocType;
  };
}

interface PortalTransportConfig {
  degradedTimeoutMs?: number;
  forwardResponseCookiesOnPagination?: boolean;
}

interface AdapterPostProcessContext {
  depth: ScanDepth;
  cookies?: string;
  timeoutMs?: number;
  fetchHtml: (url: string, cookies?: string, timeoutMs?: number) => Promise<{ html: string }>;
  parseAndSanitize: (html: string) => RawScrapedItem[];
}

export interface PortalAdapter {
  readonly portalIds: readonly string[];
  scrapeListings?: (portal: PortalWithSession, ctx: AdapterScrapeContext) => Promise<ScrapeResult | null>;
  parseHtml?: ($: cheerio.CheerioAPI, portal: PortalDefinition) => HtmlParseMatchResult;
  postProcessListings?: (
    items: RawScrapedItem[],
    portal: PortalWithSession,
    ctx: AdapterPostProcessContext
  ) => Promise<RawScrapedItem[]>;
  transport?: PortalTransportConfig;
  isDetailDiscoveryUrl?: (url: string) => boolean;
  enrichDetail?: (ctx: AdapterDetailContext) => Promise<DetailEnrichmentResult | null>;
}
