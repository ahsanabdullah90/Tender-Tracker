import type { PortalActivity, PortalHealthState, PortalHealthVerdict } from '../../src/shared/portalHealth.js';

const TONES: Record<PortalHealthState, PortalHealthVerdict['tone']> = {
  not_checked: 'muted',
  blocked: 'danger',
  page_empty: 'warn',
  layout_changed: 'warn',
  incomplete: 'warn',
  documents_failing: 'warn',
  quiet: 'warn',
  healthy: 'ok'
};

const LABELS: Record<PortalHealthState, string> = {
  not_checked: 'Not checked yet',
  blocked: 'Blocked',
  page_empty: 'Page empty',
  layout_changed: 'Layout changed?',
  incomplete: 'Incomplete scan',
  documents_failing: 'Documents failing',
  quiet: 'Quiet',
  healthy: 'Healthy'
};

/** A PortalActivity row as GET /api/portals/activity returns it, with a fixed health verdict. */
export function activity(
  portal_id: string,
  state: PortalHealthState,
  line: string,
  extra: Partial<PortalActivity> = {}
): PortalActivity {
  return {
    portal_id,
    portal_name: `Portal ${portal_id}`,
    category: 'Regulatory',
    status: 'online',
    last_scan_at: '2026-12-10T05:00:00.000Z',
    last_success_at: '2026-12-10T05:00:00.000Z',
    consecutive_zero_yields: 0,
    pages_scanned: 1,
    pages_available: null,
    quiet_after_days: null,
    activeDays: [],
    lastNewListingAt: null,
    recentRelevantOpen: 0,
    recentMissingDocuments: 0,
    last_error_code: null,
    last_error_message: null,
    listedLastScan: 10,
    lastGoodScanAt: '2026-12-10T05:00:00.000Z',
    newThisWeek: 0,
    relevantOpen: 0,
    relevantWithDocuments: 0,
    failedDocuments: 0,
    retryingDocuments: 0,
    noticeOnly: 0,
    needsSignIn: 0,
    health: { state, tone: TONES[state], label: LABELS[state], line, quietAfterDays: 7, usualGapDays: null },
    ...extra
  };
}

/** A fetch stub that answers /api/portals/activity with `portals` and `{}` elsewhere. */
export function activityFetch(portals: PortalActivity[], runs: unknown[] = []) {
  return async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.includes('/api/portals/activity')
      ? { generatedAt: '2026-12-10T05:00:00.000Z', portals }
      : url.includes('/runs')
        ? { runs }
        : {};
    return { ok: true, status: 200, json: async () => body } as Response;
  };
}
