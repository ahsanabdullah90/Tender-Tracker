interface PaginationConfig {
  kind: 'query' | 'postback' | 'click' | 'api';
  param?: string;
  maxPages: number;
  quickMaxPages?: number;
  deepMaxPages?: number;
  /**
   * For boards that list closed notices among open ones (newest first): keep reading until this many
   * pages in a row hold no open tender, instead of stopping at already-known pages.
   */
  stopAfterClosedPages?: number;
}

export interface PortalDefinition {
  id: string;
  name: string;
  category: 'Regulatory' | 'Federal/Regional' | 'Tech & Skills' | 'Multilateral' | 'Aggregator';
  tier: 'playwright' | 'http';
  baseUrl: string;
  tendersUrl: string;
  fileCode?: string;
  loginUrl?: string;
  description: string;
  defaultKeywords: string[];
  accessMode: 'public' | 'login_required' | 'cloudflare' | 'offline_broken';
  verifiedStatus: string;
  pagination?: PaginationConfig;
}

/** The eight statutory procurement boards (Federal PPRA runs two: EPMS and EPADS): their records outrank individual-agency and aggregator listings. */
const STATUTORY_PORTAL_IDS: ReadonlySet<string> = new Set([
  'epms_ppra',
  'epads_federal',
  'punjab_eproc',
  'sppra',
  'bppra',
  'kppra',
  'gilgit',
  'ajk_ppra'
]);

export function isStatutoryPortalId(portalId?: string | null): boolean {
  return Boolean(portalId && STATUTORY_PORTAL_IDS.has(portalId));
}

export const PORTAL_DEFINITIONS: PortalDefinition[] = [
  // 1. Regulatory Authorities (PPRAs)
  {
    id: 'epms_ppra',
    name: 'Federal PPRA (EPMS)',
    category: 'Regulatory',
    tier: 'http',
    baseUrl: 'https://epms.ppra.gov.pk',
    tendersUrl: 'https://epms.ppra.gov.pk/public/tenders/active-tenders?status=1',
    fileCode: 'FPPRA',
    description:
      'Federal Public Procurement Regulatory Authority open tender board (50/page + public PDFs & bid security)',
    defaultKeywords: ['construction', 'solar', 'stationery', 'education', 'tvet'],
    accessMode: 'public',
    verifiedStatus: 'Verified open Federal EPMS SSR tender board (50/page, Published filter + public PDFs)',
    pagination: { kind: 'query', param: 'page', maxPages: 6, quickMaxPages: 4, deepMaxPages: 20 }
  },
  {
    id: 'epads_federal',
    name: 'Federal PPRA (EPADS)',
    category: 'Regulatory',
    tier: 'http',
    baseUrl: 'https://epads.gov.pk',
    tendersUrl: 'https://epads.gov.pk/',
    fileCode: 'FEPADS',
    description:
      'Federal e-Pak Acquisition & Disposal System (EPADS v2.0) open opportunities, 100 per page, sorted by closing date (bidding documents and annexures are public PDFs)',
    defaultKeywords: ['construction', 'solar', 'stationery', 'education', 'tvet'],
    accessMode: 'public',
    verifiedStatus:
      'Verified open Federal EPADS listing (about 1,500 open, 15 pages, Dec 2026); documents download without login',
    pagination: { kind: 'query', param: 'page', maxPages: 20, stopAfterClosedPages: 2 }
  },
  {
    id: 'punjab_eproc',
    name: 'Punjab PPRA (eproc.punjab.gov.pk)',
    category: 'Regulatory',
    tier: 'http',
    baseUrl: 'https://eproc.punjab.gov.pk',
    tendersUrl: 'https://eproc.punjab.gov.pk/ActiveTenders.aspx',
    fileCode: 'PPPRA',
    description: 'Punjab provincial e-Procurement portal (865+ live tenders, no login needed)',
    defaultKeywords: ['renovation', 'photovoltaic', 'stationery', 'consultancy', 'civil works'],
    accessMode: 'public',
    verifiedStatus: 'Working — Top provincial source',
    pagination: { kind: 'postback', maxPages: 3, quickMaxPages: 3, deepMaxPages: 10 }
  },
  {
    id: 'sppra',
    name: 'Sindh SPPRA (portalsindh.eprocure.gov.pk)',
    category: 'Regulatory',
    tier: 'http',
    baseUrl: 'https://portalsindh.eprocure.gov.pk',
    tendersUrl: 'https://portalsindh.eprocure.gov.pk/#/',
    fileCode: 'SPPRA',
    description:
      'Sindh Public Procurement Regulatory Authority EPADS public portal (13,500+ live tenders via public JSON API & DMS PDFs)',
    defaultKeywords: ['masonry', 'solarization', 'curriculum', 'toner', 'infrastructure'],
    accessMode: 'public',
    verifiedStatus: 'Working — Live SPPRA EPADS public JSON API & DMS PDF downloads',
    pagination: { kind: 'api', maxPages: 12, quickMaxPages: 12, deepMaxPages: 20 }
  },
  {
    id: 'kppra',
    name: 'Khyber Pakhtunkhwa KPPRA',
    category: 'Regulatory',
    tier: 'http',
    baseUrl: 'https://kp.gov.pk',
    tendersUrl: 'https://kp.gov.pk/tenders',
    fileCode: 'KPPRA',
    description:
      'Khyber Pakhtunkhwa tenders from EPADS (portalkp.eprocure.gov.pk public JSON API, read from the last page backwards) plus the kp.gov.pk feed',
    defaultKeywords: ['civil works', 'solarization', 'textbooks', 'equipment'],
    accessMode: 'public',
    verifiedStatus: 'Working — KP EPADS public JSON API (about 240 open tenders, Dec 2026)',
    pagination: { kind: 'api', maxPages: 10, quickMaxPages: 10, deepMaxPages: 15 }
  },
  {
    id: 'bppra',
    name: 'Balochistan BPPRA',
    category: 'Regulatory',
    tier: 'playwright',
    baseUrl: 'https://bpptwo.vdc.services:5451',
    tendersUrl: 'https://bpptwo.vdc.services:5451/Tenders',
    fileCode: 'BPPRA',
    description:
      'Balochistan Public Procurement Regulatory Authority ePPS portal (400+ active tenders across Tenders, RFP, Pre-Qualification & EOI + NIT/BOQ API)',
    defaultKeywords: ['infrastructure', 'solar', 'office supplies', 'training'],
    accessMode: 'public',
    verifiedStatus: 'Working — Live BPPRA Blazor active tenders (100/page) & :9446 NIT/BOQ API',
    pagination: { kind: 'click', maxPages: 3, quickMaxPages: 2, deepMaxPages: 5 }
  },
  {
    id: 'ajk_ppra',
    name: 'AJK PPRA (ajkppra.gov.pk)',
    category: 'Regulatory',
    tier: 'http',
    baseUrl: 'https://www.ajkppra.gov.pk',
    tendersUrl: 'https://www.ajkppra.gov.pk/advertisements.php',
    fileCode: 'AJKPPRA',
    description: 'Azad Jammu & Kashmir Public Procurement Regulatory Authority active procurement advertisements board',
    defaultKeywords: ['civil works', 'education', 'solar', 'equipment', 'printing'],
    accessMode: 'public',
    verifiedStatus: 'Working — Live AJK PPRA active procurement board'
  },

  // 2. Federal & Regional Government Entities
  {
    id: 'fde',
    name: 'Federal Directorate of Education (FDE)',
    category: 'Federal/Regional',
    tier: 'http',
    baseUrl: 'https://fde.gov.pk',
    tendersUrl: 'https://fde.gov.pk/download-category/tender/',
    fileCode: 'FDE',
    description: 'Islamabad Capital Territory educational procurement & school solarization',
    defaultKeywords: ['textbooks', 'school supplies', 'solarization', 'furniture'],
    accessMode: 'public',
    verifiedStatus: 'Working — Corrected URL'
  },
  {
    id: 'mofept',
    name: 'Ministry of Federal Education & Professional Training',
    category: 'Federal/Regional',
    tier: 'http',
    baseUrl: 'https://mofept.gov.pk',
    tendersUrl: 'https://mofept.gov.pk/Tenders',
    fileCode: 'MOFEPT',
    description: 'Federal education ministry active tenders with built-in search box',
    defaultKeywords: ['curriculum', 'technical training', 'capacity building', 'it consumables'],
    accessMode: 'public',
    verifiedStatus: 'Working — 18 active tenders'
  },
  {
    id: 'gilgit',
    name: 'Gilgit-Baltistan PPRA (gbppra.gov.pk)',
    category: 'Regulatory',
    tier: 'http',
    baseUrl: 'https://gbppra.gov.pk',
    tendersUrl: 'https://gbppra.gov.pk/viewall',
    fileCode: 'GBPPRA',
    description:
      'Gilgit-Baltistan Public Procurement Regulatory Authority active procurement board (gbppra.gov.pk/viewall)',
    defaultKeywords: ['civil works', 'solar', 'education', 'printing'],
    accessMode: 'public',
    verifiedStatus: 'Working — Live GBPPRA procurement board with query pagination',
    pagination: {
      kind: 'query',
      param: 'page',
      maxPages: 12,
      quickMaxPages: 12,
      deepMaxPages: 15,
      stopAfterClosedPages: 2
    }
  },

  // 3. Technology, Skills & Education Authorities
  {
    id: 'pseb',
    name: 'Pakistan Software Export Board (TechDestination)',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://techdestination.com',
    tendersUrl: 'https://techdestination.com/tenders/',
    fileCode: 'PSEB',
    description: 'Rebranded from pseb.org.pk to techdestination.com/tenders/',
    defaultKeywords: ['it consumables', 'training', 'video production', 'office supplies'],
    accessMode: 'public',
    verifiedStatus: 'Working — Rebranded to TechDestination'
  },
  {
    id: 'psdf',
    name: 'Punjab Skills Development Fund (PSDF)',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://psdf.org.pk',
    tendersUrl: 'https://psdf.org.pk/procurement',
    fileCode: 'PSDF',
    description: 'Apex skills development fund active procurements & TVET schemes',
    defaultKeywords: ['tvet', 'vocational', 'technical training', 'employability'],
    accessMode: 'public',
    verifiedStatus: 'Working — Active procurements'
  },
  {
    id: 'psda',
    name: 'Punjab Skills Development Authority (PSDA)',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://psda.punjab.gov.pk',
    tendersUrl: 'https://psda.punjab.gov.pk/tenders',
    fileCode: 'PSDA',
    description: 'Provincial regulatory authority for vocational and technical institutions',
    defaultKeywords: ['capacity building', 'vocational courses', 'training'],
    accessMode: 'public',
    verifiedStatus: 'Working — Currently 0 open tenders'
  },
  {
    id: 'kptevta',
    name: 'KP Technical Education & Vocational Training Authority (KP-TEVTA)',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://kptevta.gov.pk',
    tendersUrl: 'https://kptevta.gov.pk/category/tender/',
    fileCode: 'KPTEVTA',
    description:
      'Khyber Pakhtunkhwa TVET colleges, ERP & vocational training procurements via WP REST API & SSR archive',
    defaultKeywords: ['tvet', 'training', 'erp', 'solarization', 'equipment', 'vocational'],
    accessMode: 'public',
    verifiedStatus: 'Working — Live KP-TEVTA WP REST v2 API (categories 9,37) + SSR archive fallback',
    pagination: { kind: 'api', maxPages: 3, quickMaxPages: 2, deepMaxPages: 5 }
  },

  {
    id: 'navttc',
    name: 'NAVTTC Notices and Tenders',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://navttc.gov.pk',
    tendersUrl: 'https://navttc.gov.pk/notices/',
    fileCode: 'NAVTTC',
    description: 'National Vocational and Technical Training Commission: own tender and EOI adverts (trial source)',
    defaultKeywords: ['training', 'tvet', 'vocational', 'consultancy'],
    accessMode: 'public',
    verifiedStatus: 'Trial since 25 Dec 2026, review on 8 Jan 2027'
  },

  // 4. International & Multilateral Agencies
  {
    id: 'ungm',
    name: 'United Nations Global Marketplace (UNGM)',
    category: 'Multilateral',
    tier: 'http',
    baseUrl: 'https://www.ungm.org',
    tendersUrl: 'https://www.ungm.org/Public/Notice',
    fileCode: 'UNGM',
    description: 'UN agencies procurement for Pakistan operations (ILO, FAO, UNICEF, UNESCO, WFP, WHO, UNOPS, etc.)',
    defaultKeywords: ['education', 'clean energy', 'rehabilitation', 'advocacy campaign'],
    accessMode: 'public',
    verifiedStatus: 'Working — Pakistan-filtered HTTP Search API',
    pagination: { kind: 'query', param: 'page', maxPages: 4, quickMaxPages: 2, deepMaxPages: 6 }
  },
  {
    id: 'giz',
    name: 'Deutsche Gesellschaft für Internationale Zusammenarbeit (GIZ)',
    category: 'Multilateral',
    tier: 'http',
    baseUrl: 'https://ausschreibungen.giz.de',
    tendersUrl: 'https://ausschreibungen.giz.de/Satellite/company/welcome.do',
    fileCode: 'GIZ',
    description: 'German development agency e-tender list (open calls only)',
    defaultKeywords: ['tvet', 'renewable energy', 'technical training', 'capacity building'],
    accessMode: 'public',
    verifiedStatus: 'Working — GIZ e-tender list (16 Dec 2026)'
  },
  {
    id: 'undp',
    name: 'UNDP Procurement Notices (Pakistan)',
    category: 'Multilateral',
    tier: 'http',
    baseUrl: 'https://procurement-notices.undp.org',
    tendersUrl: 'https://procurement-notices.undp.org/index.cfm',
    fileCode: 'UNDP',
    description: 'United Nations Development Programme Pakistan firm-level RFPs, ITBs, RFQs & EOIs',
    defaultKeywords: ['RFP', 'ITB', 'RFQ', 'EOI', 'digital skills', 'training', 'solar', 'consultancy', 'evaluation'],
    accessMode: 'public',
    verifiedStatus: 'Working — Public SSR ColdFusion board + Quantum/legacy detail enrichment'
  },
  {
    id: 'worldbank',
    name: 'World Bank Procurement Notices (Pakistan)',
    category: 'Multilateral',
    tier: 'http',
    baseUrl: 'https://projects.worldbank.org',
    tendersUrl: 'https://projects.worldbank.org/en/projects-operations/procurement?ctrycode=PK',
    fileCode: 'WB',
    description: 'World Bank funded Pakistan firm-level RFBs, RFPs, RFQs & EOIs across federal and provincial PIUs',
    defaultKeywords: ['RFP', 'RFB', 'RFQ', 'EOI', 'consultancy', 'education', 'energy', 'solar', 'health', 'digital'],
    accessMode: 'public',
    verifiedStatus: 'Working — Official World Bank v2/procnotices JSON REST API (Firms Only)',
    pagination: { kind: 'query', param: 'os', maxPages: 3, quickMaxPages: 2, deepMaxPages: 4 }
  },
  {
    id: 'akrsp',
    name: 'Aga Khan Rural Support Programme (AKRSP)',
    category: 'Multilateral',
    tier: 'http',
    baseUrl: 'https://akrsp.org.pk',
    tendersUrl: 'https://akrsp.org.pk/tenders-procurement/',
    fileCode: 'AKRSP',
    description:
      'Donor-funded NGO supply, solar, hydropower and civil works tenders in Gilgit-Baltistan, Chitral and Sindh',
    defaultKeywords: ['supply', 'solar', 'hydropower', 'civil works', 'installation', 'construction'],
    accessMode: 'public',
    verifiedStatus: 'Working — WordPress REST v2 tender feed + detail-page closing dates',
    pagination: { kind: 'api', maxPages: 1, quickMaxPages: 1, deepMaxPages: 4 }
  },

  // 5. Aggregators & Classified Sources
  {
    id: 'brightspyre',
    name: 'BrightSpyre Tenders & Consultancies',
    category: 'Aggregator',
    tier: 'http',
    baseUrl: 'https://resume.brightspyre.com',
    tendersUrl: 'https://resume.brightspyre.com/jobs?category=604',
    fileCode: 'BSPYRE',
    description: 'NGO, INGO, and donor-funded firm-level tenders & consultancies',
    defaultKeywords: ['RFP', 'RFQ', 'EOI', 'consultancy', 'evaluation', 'baseline', 'solar', 'education', 'training'],
    accessMode: 'public',
    verifiedStatus: 'Working — Direct HTTP Schema.org RDFa (Firms Only)',
    pagination: { kind: 'query', param: 'page', maxPages: 4, quickMaxPages: 2, deepMaxPages: 4 }
  },
  {
    id: 'tender_services',
    name: 'Tender Services Pakistan',
    category: 'Aggregator',
    tier: 'http',
    baseUrl: 'https://tenderservice.pk',
    tendersUrl: 'https://tenderservice.pk',
    loginUrl: 'https://tenderservice.pk/permits/login.php',
    fileCode: 'TSP',
    description: 'Commercial aggregator consolidating nationwide newspaper tender notices',
    defaultKeywords: ['construction', 'solar', 'education', 'stationery', 'video production'],
    accessMode: 'public',
    verifiedStatus: 'Working — Public HTTP listing + optional authenticated clipping OCR',
    pagination: { kind: 'query', param: 'page', maxPages: 5, quickMaxPages: 2, deepMaxPages: 5 }
  }
];

/**
 * Portals taken out of the canonical list because they never yielded a tender (D7-10: the PID homepage
 * shows press releases). Startup treats them like a portal the operator deleted: any stored row is
 * dropped and the id is kept in `deleted_portals`, so it is not seeded again; **Add portal** can still add it.
 */
export const RETIRED_PORTAL_IDS: readonly string[] = ['pid'];
