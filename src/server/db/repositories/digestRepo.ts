import { db } from '../connection.js';
import { NOT_FIT_REVIEW_SQL, NOT_STAGING_SQL } from './tenderLifecycleRepo.js';
import { DigestAlertItem, DigestSummary } from '../../../shared/types.js';
import type { CountRow } from '../rowTypes.js';
import type { Tender } from '../../../shared/types.js';
import { getAppSetting, setAppSetting } from './appSettingsRepo.js';

/** Alerts digest: closing-soon summary and the webhook/SMTP digest settings (SMTP password sealed at rest). */

/**
 * Proactive closing alerts & daily digest summary (Plan B).
 * Queries active non-Passed/non-Won/non-Lost tenders closing within `withinHours` (default 48h),
 * unacknowledged corrigenda, and new matches discovered in the last 24h.
 */
export type ClosingDigestRow = Pick<
  Tender,
  | 'id'
  | 'reference_no'
  | 'title'
  | 'organization'
  | 'portal_id'
  | 'portal_name'
  | 'pipeline_status'
  | 'closing_date_formatted'
  | 'direct_url'
  | 'is_bookmarked'
> & { closing_date: string };

export function getAlertsDigest(withinHours: number = 48): DigestSummary {
  const safeHours = Math.max(1, Math.min(336, Math.floor(withinHours) || 48));
  const nowMs = Date.now();

  const closingRows = db
    .prepare(
      `
    SELECT id, reference_no, title, organization, portal_id, portal_name,
           pipeline_status, closing_date, closing_date_formatted, direct_url, is_bookmarked
    FROM tenders
    WHERE ${NOT_STAGING_SQL}
      AND closing_date IS NOT NULL
      AND julianday(closing_date) > julianday('now')
      AND julianday(closing_date) <= julianday('now', ?)
      AND pipeline_status NOT IN ('Won', 'Lost', 'Passed')
      AND ${NOT_FIT_REVIEW_SQL}
    ORDER BY julianday(closing_date) ASC
    LIMIT 50
  `
    )
    .all(`+${safeHours} hours`) as ClosingDigestRow[];

  const closingSoon: DigestAlertItem[] = closingRows.map(r => {
    const closeMs = new Date(r.closing_date).getTime();
    const hoursRemaining = Math.max(0, Math.round(((closeMs - nowMs) / 3600000) * 10) / 10);
    return {
      id: r.id,
      reference_no: r.reference_no ?? null,
      title: r.title,
      organization: r.organization,
      portal_id: r.portal_id,
      portal_name: r.portal_name,
      pipeline_status: r.pipeline_status,
      closing_date: r.closing_date,
      closing_date_formatted: r.closing_date_formatted || 'Not Available',
      hours_remaining: hoursRemaining,
      direct_url: r.direct_url,
      is_bookmarked: Number(r.is_bookmarked || 0)
    };
  });

  const unackCorrigendaCount =
    (
      db
        .prepare(
          `
    SELECT COUNT(*) as c FROM corrigendum_logs WHERE is_acknowledged = 0
  `
        )
        .get() as CountRow
    ).c || 0;

  const newMatchesLast24hCount =
    (
      db
        .prepare(
          `
    SELECT COUNT(*) as c FROM tenders
    WHERE ${NOT_STAGING_SQL}
      AND julianday(created_at) >= julianday('now', '-24 hours')
      AND ${NOT_FIT_REVIEW_SQL}
  `
        )
        .get() as CountRow
    ).c || 0;

  return {
    generatedAt: new Date(nowMs).toISOString(),
    withinHours: safeHours,
    closingSoonCount: closingSoon.length,
    closingSoon,
    unacknowledgedCorrigendaCount: unackCorrigendaCount,
    newMatchesLast24hCount
  };
}

export interface DigestSmtpSettings {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  hasPassword: boolean;
  from: string;
  to: string;
}

export interface DigestSmtpRuntimeConfig {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  to: string;
}

export interface DigestSettings {
  enabled: boolean;
  webhookUrl: string;
  withinHours: number;
  lastSentDatePkt: string | null;
  smtp: DigestSmtpSettings;
}

export interface UpdateDigestSettingsInput {
  enabled?: boolean;
  webhookUrl?: string;
  withinHours?: number;
  smtp?: Partial<{
    enabled: boolean;
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string | null;
    clearPassword: boolean;
    from: string;
    to: string;
  }>;
}

export function clampSmtpPort(raw: unknown): number {
  const num = Number(raw);
  if (Number.isInteger(num) && num >= 1 && num <= 65535) return num;
  return 587;
}

/**
 * Returns full SMTP runtime configuration including stored password (for internal
 * scheduler/route delivery only — never serialize `pass` to HTTP responses).
 */
export function getDigestSmtpRuntimeConfig(): DigestSmtpRuntimeConfig {
  const enabled = getAppSetting('digest_smtp_enabled') === 'true';
  const host = (getAppSetting('digest_smtp_host') ?? process.env.SMTP_HOST ?? '').trim();
  const portRaw = getAppSetting('digest_smtp_port') ?? process.env.SMTP_PORT ?? '587';
  const port = clampSmtpPort(portRaw);
  const secureSetting = getAppSetting('digest_smtp_secure') ?? process.env.SMTP_SECURE;
  const secure =
    secureSetting !== null && secureSetting !== undefined
      ? secureSetting.trim().toLowerCase() === 'true'
      : port === 465;
  const user = (getAppSetting('digest_smtp_user') ?? process.env.SMTP_USER ?? '').trim();
  const pass = (getAppSetting('digest_smtp_pass') ?? process.env.SMTP_PASS ?? '').trim();
  const from = (getAppSetting('digest_smtp_from') ?? process.env.SMTP_FROM ?? user).trim();
  const to = (getAppSetting('digest_smtp_to') ?? process.env.SMTP_TO ?? '').trim();
  return { enabled, host, port, secure, user, pass, from, to };
}

export function getDigestSettings(): DigestSettings {
  const enabled = getAppSetting('digest_enabled') === 'true';
  const webhookUrl = getAppSetting('digest_webhook_url') || '';
  const hoursRaw = Number(getAppSetting('digest_within_hours') || '48');
  const withinHours = Number.isFinite(hoursRaw) && hoursRaw >= 1 && hoursRaw <= 336 ? Math.floor(hoursRaw) : 48;
  const lastSentDatePkt = getAppSetting('last_digest_sent_at');
  const runtimeSmtp = getDigestSmtpRuntimeConfig();
  return {
    enabled,
    webhookUrl,
    withinHours,
    lastSentDatePkt,
    smtp: {
      enabled: runtimeSmtp.enabled,
      host: runtimeSmtp.host,
      port: runtimeSmtp.port,
      secure: runtimeSmtp.secure,
      user: runtimeSmtp.user,
      hasPassword: Boolean(runtimeSmtp.pass),
      from: runtimeSmtp.from,
      to: runtimeSmtp.to
    }
  };
}

export function updateDigestSettings(input: UpdateDigestSettingsInput): DigestSettings {
  if (input.enabled !== undefined) {
    setAppSetting('digest_enabled', input.enabled ? 'true' : 'false');
  }
  if (input.webhookUrl !== undefined) {
    setAppSetting('digest_webhook_url', input.webhookUrl.trim() || null);
  }
  if (input.withinHours !== undefined) {
    const clamped = Math.max(1, Math.min(336, Math.floor(Number(input.withinHours) || 48)));
    setAppSetting('digest_within_hours', String(clamped));
  }
  if (input.smtp) {
    const s = input.smtp;
    if (s.enabled !== undefined) {
      setAppSetting('digest_smtp_enabled', s.enabled ? 'true' : 'false');
    }
    if (s.host !== undefined) {
      setAppSetting('digest_smtp_host', s.host.trim() || null);
    }
    if (s.port !== undefined) {
      setAppSetting('digest_smtp_port', String(clampSmtpPort(s.port)));
    }
    if (s.secure !== undefined) {
      setAppSetting('digest_smtp_secure', s.secure ? 'true' : 'false');
    }
    if (s.user !== undefined) {
      setAppSetting('digest_smtp_user', s.user.trim() || null);
    }
    if (s.clearPassword === true || s.pass === null) {
      setAppSetting('digest_smtp_pass', null);
    } else if (typeof s.pass === 'string' && s.pass.trim().length > 0) {
      setAppSetting('digest_smtp_pass', s.pass.trim());
    }
    if (s.from !== undefined) {
      setAppSetting('digest_smtp_from', s.from.trim() || null);
    }
    if (s.to !== undefined) {
      setAppSetting('digest_smtp_to', s.to.trim() || null);
    }
  }
  return getDigestSettings();
}
