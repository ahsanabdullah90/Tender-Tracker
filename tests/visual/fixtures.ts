import type { Page, Route } from '@playwright/test';

/*
  Deterministic API mocks shared by the Playwright specs (resolution and accessibility).
  Every /api call is answered here, so no database, scan or network is involved.
*/

const DAY = 86_400_000;
const NOW = Date.now();
const PORTALS = [
  ['sppra', 'Sindh PPRA'],
  ['kppra', 'KP PPRA'],
  ['punjab_eproc', 'Punjab e-Procurement'],
  ['epms_ppra', 'PPRA EPMS'],
  ['bppra', 'Balochistan PPRA']
];

function tender(i: number, status = 'New Opportunity') {
  const [portalId, portalName] = PORTALS[i % PORTALS.length];
  return {
    id: `v-${status === 'New Opportunity' ? 'in' : 'pl'}-${i}`,
    reference_no: `REF-${1000 + i}`,
    title: `Supply and installation of equipment package ${i + 1} for district facilities`,
    description: 'Procurement of goods and related services.',
    portal_id: portalId,
    portal_name: portalName,
    organization: `Department ${(i % 7) + 1}`,
    closing_date: new Date(NOW + ((i % 20) + 1) * DAY).toISOString(),
    closing_date_raw: '',
    publish_date: new Date(NOW - 5 * DAY).toISOString(),
    estimated_value_pkr: 1_000_000 + i * 50_000,
    tender_url: 'https://example.invalid/t',
    direct_url: 'https://example.invalid/t',
    pipeline_status: status,
    matched_keyword: 'equipment',
    match_score: 80,
    is_bookmarked: 0,
    viewed: i % 3 === 0 ? 1 : 0,
    status_notes: '',
    has_corrigendum: 0,
    domain_tracks: ['Equipment'],
    cached_dossiers: [],
    created_at: new Date(NOW - 6 * DAY).toISOString(),
    updated_at: new Date(NOW - DAY).toISOString()
  };
}

export const INBOX = Array.from({ length: 60 }, (_, i) => tender(i));
export const PIPELINE = ['Under Review', 'Preparing Bid', 'Submitted', 'Won', 'Lost'].flatMap((s, si) =>
  Array.from({ length: 3 }, (_, i) => tender(si * 3 + i, s))
);

const PORTAL_HEALTH = PORTALS.map(([id, name], i) => ({
  portal_id: id,
  portal_name: name,
  status: i === 4 ? 'error' : 'online',
  category: 'Provincial',
  consecutive_failures: i === 4 ? 4 : 0,
  consecutive_zero_yields: 0,
  last_items_found: 12,
  last_scan_at: new Date(NOW - 3_600_000).toISOString(),
  last_success_at: i === 4 ? null : new Date(NOW - 3_600_000).toISOString(),
  requires_auth: 0,
  requires_hitl: 0
}));

const CORRIGENDA = [
  {
    id: 'c-1',
    tender_id: 'v-in-1',
    tender_title: INBOX[1].title,
    portal_name: 'KP PPRA',
    change_type: 'deadline_extension',
    previous_value: '01/12/2026',
    new_value: '15/12/2026',
    detected_at: new Date(NOW - DAY).toISOString(),
    acknowledged: 0
  }
];

/** The qualify page of the first pipeline tender (EX-1b), made up. */
const QUALIFY_REPORT = {
  tender_id: 'qualify',
  team: ['Example Assessments'],
  conditions: [
    {
      id: 'q1',
      text: 'The firm must be in business for at least 5 years.',
      source: 'RFP.pdf p.4',
      result: 'pass',
      note: 'Needs at least 5 years; proven 9 years, recorded 9 years.',
      claims: []
    },
    {
      id: 'q2',
      text: 'Average annual turnover of at least PKR 200 million.',
      source: 'RFP.pdf p.4',
      result: 'fail',
      note: 'Needs at least PKR 200,000,000; proven PKR 80,000,000, recorded PKR 80,000,000. Turnover is from company record; no file checked.',
      claims: []
    }
  ],
  criteria: [
    {
      id: 'q3',
      text: 'Similar assignments completed in the last five years',
      source: 'RFP.pdf p.9',
      scoring: 'counted',
      max: 20,
      strict: 8,
      accepted: 12,
      strict_band: '2 projects = 8 marks',
      accepted_band: '3 projects = 12 marks',
      next: '1 project more gives 12 marks',
      flags: ['This line has both bands and a per-item rule; check which the client uses.'],
      claims: [
        {
          company: 'Example Assessments',
          label: 'Student assessment services',
          value: 'PKR 60,000,000',
          proof: 'Completion certificate',
          page: null,
          counts_strict: true,
          counts_accepted: true,
          tests: [{ name: 'Finished', ok: true }]
        }
      ]
    },
    {
      id: 'q4',
      text: 'Approach and methodology',
      source: 'RFP.pdf p.10',
      scoring: 'judged',
      max: 40,
      strict: null,
      accepted: null,
      strict_band: '',
      accepted_band: '',
      next: null,
      flags: [],
      claims: []
    }
  ],
  totals: {
    marks: 60,
    counted: 20,
    judged: 40,
    unset: 0,
    unchecked: 0,
    strict: 8,
    accepted: 12,
    judged_share: 67
  },
  pass_mark: { marks: 42, from: 'Pass mark 70%' },
  pass_mark_check: null,
  price_lines: 1,
  needs_judged: null,
  verdict: 'partner',
  reasons: ['Not met: Average annual turnover of at least PKR 200 million.'],
  questions: ['Similar assignments: no band covers between 4 and 5 projects.'],
  earlier_lines: 0
};

const HEALTH_REPORT = {
  generatedAt: new Date(NOW).toISOString(),
  overall: 'danger',
  sections: [
    {
      id: 'portals',
      title: 'Portals',
      tone: 'warn',
      line: '3 of 22 portals need a look. Last good scan: 2 hours ago.'
    },
    { id: 'documents', title: 'Document queue', tone: 'ok', line: '4 waiting, 1 downloading now.' },
    { id: 'ai', title: 'AI connections', tone: 'ok', line: '2 connections with a key. Spent today: $0.42.' },
    { id: 'backup', title: 'Last backup', tone: 'danger', line: 'The newest daily backup was made 4 days ago.' },
    { id: 'sync', title: 'OneDrive sync', tone: 'muted', line: 'This PC has not synced through OneDrive.' },
    { id: 'disk', title: 'Free disk space', tone: 'ok', line: '80 GB free of 476 GB.' },
    { id: 'database', title: 'Database check', tone: 'ok', line: 'No damage found. Checked 3 hours ago.' },
    {
      id: 'restore',
      title: 'Restore drill',
      tone: 'ok',
      line: 'A test restore 6 days ago worked: 1,240 tenders and 56 saved files.'
    }
  ],
  portals: Array.from({ length: 22 }, (_, i) => ({
    id: `hp-${i}`,
    name: `Procurement portal number ${i + 1}`,
    tone: i < 3 ? 'warn' : 'ok',
    label: i === 0 ? 'Layout changed?' : i < 3 ? 'Quiet' : 'Healthy',
    line:
      i === 0
        ? 'Fewer fields filled in: closing dates'
        : i < 3
          ? 'Quiet for 9 days (usually 2)'
          : 'Last new listing today',
    lastGoodScanAt: new Date(NOW - 2 * 3_600_000).toISOString(),
    layoutAlarm: i === 0
  })),
  aiConnections: [
    { id: 'deepseek', name: 'DeepSeek', hasKey: true },
    { id: 'claude', name: 'Anthropic Claude', hasKey: true },
    { id: 'gemini', name: 'Google Gemini', hasKey: false },
    { id: 'openai_compat', name: 'OpenRouter / other OpenAI-compatible', hasKey: false }
  ]
};

export async function mockApi(page: Page) {
  await page.route('**/api/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (p === '/api/scan/stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'retry: 600000\n\n' });
    }
    if (p === '/api/tenders') {
      const status = url.searchParams.get('status') || '';
      return json(status.includes('New Opportunity') ? INBOX : PIPELINE);
    }
    if (p === '/api/proposals/draft-counts') return json({ counts: { [PIPELINE[0].id]: 2 } });
    if (p === '/api/tracks') {
      return json([{ id: 'tr-1', name: 'Equipment', positive_keywords: ['equipment'], negative_keywords: [] }]);
    }
    if (p === '/api/portals') return json(PORTAL_HEALTH);
    if (p === '/api/corrigenda') return json(CORRIGENDA);
    if (p === '/api/kpis') {
      return json({
        totalTracked: INBOX.length + PIPELINE.length,
        closingSoon: 4,
        inPipeline: PIPELINE.length,
        unackCorrigenda: 1,
        totalPortals: PORTALS.length,
        onlinePortals: PORTALS.length - 1,
        hitlRequiredCount: 0,
        unreadInbox: 40
      });
    }
    if (p.startsWith('/api/system/network')) {
      return json({ state: 'online', latencyMs: 30, heavyTasksPaused: false, deferredHeavyTasks: {} });
    }
    if (p === '/api/health/report') return json(HEALTH_REPORT);
    if (p === '/api/fit/scorecard') {
      return json({
        tracked: { keywords: 9, aiOnly: 3, manual: 2 },
        inbox: { passed: 46, tracked: 14 },
        newPerDay: 8.3
      });
    }
    if (p === '/api/vault/warnings') return json({ expiringStatutoryCards: [] });
    if (p === '/api/vault/companies' || p === '/api/vault/documents' || p === '/api/vault/cards') return json([]);
    if (p === '/api/backups') return json([]);
    if (p.endsWith('/qualify')) return json(QUALIFY_REPORT);
    if (p === '/api/storage') {
      return json({
        total_bytes: 52_428_800,
        passed_bytes: 1_048_576,
        passed_tenders: 3,
        tenders_with_documents: 12,
        ai_connections: {
          deepseek: {
            provider: 'deepseek',
            configured: true,
            maskedKey: 'sk-••••9999',
            keySource: 'own',
            model: 'deepseek-flash',
            baseUrl: 'https://api.deepseek.com/v1',
            status: 'connected'
          },
          claude: {
            provider: 'claude',
            configured: false,
            maskedKey: null,
            keySource: null,
            model: 'claude-sonnet-5-5',
            baseUrl: 'https://api.anthropic.com/v1',
            status: 'not_connected'
          },
          gemini: {
            provider: 'gemini',
            configured: true,
            maskedKey: 'AIza••••1234',
            keySource: 'own',
            model: '',
            baseUrl: '',
            status: 'cooling_down'
          },
          openai_compat: {
            provider: 'openai_compat',
            configured: false,
            maskedKey: null,
            keySource: null,
            model: '',
            baseUrl: '',
            status: 'not_connected'
          }
        },
        ai_tool_models: {},
        ai_fit: {
          state: 'ok',
          model: 'claude-haiku',
          engineLabel: 'Claude Haiku',
          runsNow: true,
          profile: '',
          monthSpendUsd: 0.12,
          pending: 214,
          reviewCount: 9,
          offPeakNow: false,
          nextOffPeakLabel: null,
          lastRun: {
            at: new Date(NOW - 3 * DAY).toISOString(),
            checked: 40,
            movedToReview: 2,
            broughtBack: 1,
            error: null
          }
        },
        session_logs: [],
        failed_doc_jobs: [],
        retention: {
          enabled: true,
          graceDays: 7,
          passedRetentionDays: 30,
          pendingSlimCount: 0,
          expiredUnreviewedCount: 0,
          agedOutPassedCount: 0
        }
      });
    }
    const single = p.match(/^\/api\/tenders\/([^/]+)$/);
    if (single) return json([...INBOX, ...PIPELINE].find(t => t.id === single[1]) ?? {}, 200);
    if (route.request().method() !== 'GET') return json({ success: true });
    return json({ success: false, error: 'Not mocked in visual test' }, 404);
  });
}
