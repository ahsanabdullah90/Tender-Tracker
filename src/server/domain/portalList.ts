export interface PaginationConfig {
  kind: 'query' | 'postback' | 'click' | 'api';
  param?: string;
  maxPages: number;
  quickMaxPages?: number;
  deepMaxPages?: number;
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
  accessMode: 'public' | 'login_required' | 'cloudflare' | 'offline_broken' | 'rss';
  verifiedStatus: string;
  pagination?: PaginationConfig;
}

export const ADB_PAKISTAN_ACTIVE_TENDERS_URL =
  'https://www.adb.org/projects/tenders?searchstax[query]=*&searchstax[page]=1&searchstax[order]=ds_date_closing%20desc&searchstax[facets][0]=or:sm_fct_country:Pakistan&searchstax[facets][1]=or:sm_fct_status:Active';

/** The seven statutory procurement boards: their records outrank individual-agency and aggregator listings. */
export const STATUTORY_PORTAL_IDS: ReadonlySet<string> = new Set([
  'epms_ppra',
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
    name: 'Khyber Pakhtunkhwa KPPRA (kp.gov.pk)',
    category: 'Regulatory',
    tier: 'http',
    baseUrl: 'https://kp.gov.pk',
    tendersUrl: 'https://kp.gov.pk/tenders',
    fileCode: 'KPPRA',
    description: 'Khyber Pakhtunkhwa PPRA & KP Portal official public tenders REST API (mgn1.kp.gov.pk/api/tenders)',
    defaultKeywords: ['civil works', 'solarization', 'textbooks', 'equipment'],
    accessMode: 'public',
    verifiedStatus: 'Working — Live KP Government & KPPRA public JSON API',
    pagination: { kind: 'api', maxPages: 8, quickMaxPages: 8, deepMaxPages: 15 }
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
    id: 'ndma',
    name: 'National Disaster Management Authority (NDMA)',
    category: 'Federal/Regional',
    tier: 'http',
    baseUrl: 'https://ndma.gov.pk',
    tendersUrl: 'https://ndma.gov.pk/tenders',
    fileCode: 'NDMA',
    description: 'Federal disaster management emergency procurement (34 pages of listings)',
    defaultKeywords: ['rehabilitation', 'solar', 'supplies', 'prefabricated', 'tents'],
    accessMode: 'public',
    verifiedStatus: 'Working — 34 pages of tenders',
    pagination: { kind: 'query', param: 'page', maxPages: 3, quickMaxPages: 2, deepMaxPages: 5 }
  },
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
    pagination: { kind: 'query', param: 'page', maxPages: 4, quickMaxPages: 4, deepMaxPages: 12 }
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
    id: 'ignite',
    name: 'Ignite National Technology Fund',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://ignite.org.pk',
    tendersUrl: 'https://ignite.org.pk/procurement/',
    fileCode: 'IGNITE',
    description: 'National innovation fund procurement, RFPs & incubators',
    defaultKeywords: ['rfp', 'media production', 'consultancy', 'skill development'],
    accessMode: 'public',
    verifiedStatus: 'Working — Corrected URL (Tender Notice tab)'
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
    id: 'peef',
    name: 'Punjab Educational Endowment Fund (PEEF)',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://peef.org.pk',
    tendersUrl: 'https://peef.org.pk/tenders',
    fileCode: 'PEEF',
    description: 'Educational endowment quotations, IT consumables & stationery',
    defaultKeywords: ['printing', 'paper', 'stationery', 'toner'],
    accessMode: 'public',
    verifiedStatus: 'Working — Handled via SSL-tolerant agent'
  },
  {
    id: 'kpitb',
    name: 'Khyber Pakhtunkhwa Information Technology Board (KPITB)',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://kpitb.gov.pk',
    tendersUrl: 'https://kpitb.gov.pk/tender',
    fileCode: 'KPITB',
    description: 'Provincial IT board digital transformation, consultancy RFPs & training procurements',
    defaultKeywords: ['rfp', 'consultancy', 'it equipment', 'software', 'training', 'digital'],
    accessMode: 'public',
    verifiedStatus: 'Working — Paginated KPITB SSR tenders (?page=N) + direct PDFs',
    pagination: { kind: 'query', param: 'page', maxPages: 3, quickMaxPages: 2, deepMaxPages: 4 }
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
    id: 'stevta',
    name: 'Sindh Technical Education & Vocational Training Authority (STEVTA)',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://stevta.gos.pk',
    tendersUrl: 'https://stevta.gos.pk/Tenders.aspx',
    fileCode: 'STEVTA',
    description: 'Sindh technical and vocational institutes outsourcing, faculty & equipment tenders',
    defaultKeywords: ['tvet', 'vocational', 'it equipment', 'training', 'faculty', 'outsourcing'],
    accessMode: 'public',
    verifiedStatus: 'Working — STEVTA ASP.NET WebForms cards + lnkNext postback + Downloads/*.pdf',
    pagination: { kind: 'postback', maxPages: 2, quickMaxPages: 2, deepMaxPages: 3 }
  },
  {
    id: 'sef',
    name: 'Sindh Education Foundation (SEF)',
    category: 'Tech & Skills',
    tier: 'http',
    baseUrl: 'https://sef.org.pk',
    tendersUrl: 'https://sef.org.pk/tender',
    fileCode: 'SEF',
    description: 'Sindh Education Foundation school support, assessment, audit & consultancy tenders',
    defaultKeywords: ['education', 'printing', 'stationery', 'audit', 'assessment', 'consultancy'],
    accessMode: 'public',
    verifiedStatus: 'Working — SEF SSR DataTables board (open tenders filtered from awarded rows)'
  },

  // 4. International & Multilateral Agencies
  {
    id: 'ungm',
    name: 'United Nations Global Marketplace (UNGM)',
    category: 'Multilateral',
    tier: 'playwright',
    baseUrl: 'https://www.ungm.org',
    tendersUrl: 'https://www.ungm.org/Public/Notice',
    fileCode: 'UNGM',
    description: 'UN agencies global procurement with rich filters (1,700+ live notices)',
    defaultKeywords: ['education', 'clean energy', 'rehabilitation', 'advocacy campaign'],
    accessMode: 'public',
    verifiedStatus: 'Working — 1,700+ live notices',
    pagination: { kind: 'query', param: 'page', maxPages: 3, quickMaxPages: 2, deepMaxPages: 5 }
  },
  {
    id: 'giz',
    name: 'Deutsche Gesellschaft für Internationale Zusammenarbeit (GIZ)',
    category: 'Multilateral',
    tier: 'http',
    baseUrl: 'https://www.giz.de',
    tendersUrl: 'https://www.giz.de/en/workingwithgiz/bidding_procurement.html',
    fileCode: 'GIZ',
    description: 'German development agency country procurement (Corrected URL)',
    defaultKeywords: ['tvet', 'renewable energy', 'technical training', 'capacity building'],
    accessMode: 'public',
    verifiedStatus: 'Working — Global bidding procurement page'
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
    id: 'adb',
    name: 'Asian Development Bank (Pakistan)',
    category: 'Multilateral',
    tier: 'playwright',
    baseUrl: 'https://www.adb.org',
    tendersUrl: ADB_PAKISTAN_ACTIVE_TENDERS_URL,
    fileCode: 'ADB',
    description: 'Asian Development Bank Pakistan firm-level IFBs, PQs, RFPs & CSRNs',
    defaultKeywords: ['IFB', 'RFP', 'PQ', 'CSRN', 'consultancy', 'energy', 'solar', 'water', 'education', 'transport'],
    accessMode: 'cloudflare',
    verifiedStatus:
      'Working — ADB Pakistan SearchStax tenders portal (Active + Pakistan facets, Cloudflare Playwright + firm filter)',
    pagination: { kind: 'query', param: 'searchstax[page]', maxPages: 3, quickMaxPages: 2, deepMaxPages: 4 }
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
  },
  {
    id: 'pid',
    name: 'Press Information Department / Gazettes (PID)',
    category: 'Aggregator',
    tier: 'http',
    baseUrl: 'https://pid.gov.pk',
    tendersUrl: 'https://pid.gov.pk',
    fileCode: 'PID',
    description: 'Government statutory gazettes & Press Information Department (PID)',
    defaultKeywords: ['gazette', 'tender notice', 'corrigendum', 'extension'],
    accessMode: 'public',
    verifiedStatus: 'Working — Government gazette releases'
  }
];
