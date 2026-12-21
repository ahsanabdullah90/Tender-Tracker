import { getPktDateKey } from './pktDate.js';
import type { CompanyProfile, FirmRole } from './types.js';

/** Default look-ahead window (in calendar days) for upcoming registration renewals. */
export const DEFAULT_EXPIRY_WARNING_DAYS = 60;

export type RegistrationExpirySeverity = 'expired' | 'expiring_soon';

export interface RegistrationExpiryWarning {
  companyId: string;
  companyShortName: string;
  companyRole: FirmRole;
  registrationId: string;
  authorityLabel: string;
  regNo: string;
  validUntil: string;
  daysLeft: number;
  severity: RegistrationExpirySeverity;
}

export interface RegistrationExpiryWarningsSummary {
  warnings: RegistrationExpiryWarning[];
  expiredCount: number;
  expiringSoonCount: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const BARE_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseCalendarDayKey(raw: string | null | undefined): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  const bare = BARE_DATE_RE.exec(trimmed);
  if (bare) {
    const year = Number(bare[1]);
    const month = Number(bare[2]);
    const day = Number(bare[3]);
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
      return '';
    }
    return trimmed;
  }
  return getPktDateKey(trimmed);
}

function diffCalendarDays(fromKey: string, toKey: string): number {
  const fromMs = Date.parse(`${fromKey}T00:00:00Z`);
  const toMs = Date.parse(`${toKey}T00:00:00Z`);
  return Math.round((toMs - fromMs) / DAY_MS);
}

/**
 * Collects expired and soon-to-expire company registrations across the given companies.
 * Calendar dates are compared on Pakistan Standard Time (UTC+05:00) day boundaries.
 */
export function collectRegistrationExpiryWarnings(
  companies: readonly CompanyProfile[],
  opts?: { withinDays?: number; now?: Date | number | string }
): RegistrationExpiryWarningsSummary {
  const rawWindow = opts?.withinDays ?? DEFAULT_EXPIRY_WARNING_DAYS;
  const withinDays = Number.isFinite(rawWindow) ? Math.max(0, Math.floor(rawWindow)) : DEFAULT_EXPIRY_WARNING_DAYS;
  const todayKey = getPktDateKey(opts?.now ?? Date.now());
  if (!todayKey) {
    return { warnings: [], expiredCount: 0, expiringSoonCount: 0 };
  }

  const warnings: RegistrationExpiryWarning[] = [];
  let expiredCount = 0;
  let expiringSoonCount = 0;

  for (const company of companies) {
    const registrations = company.registrations;
    if (!Array.isArray(registrations) || registrations.length === 0) continue;

    const companyShortName = company.short_name?.trim() || company.legal_name?.trim() || company.id;
    const companyRole: FirmRole = company.firm_role ?? 'own_primary';

    for (const reg of registrations) {
      const targetKey = parseCalendarDayKey(reg.validUntil);
      if (!targetKey) continue;

      const daysLeft = diffCalendarDays(todayKey, targetKey);
      let severity: RegistrationExpirySeverity;
      if (daysLeft < 0) {
        severity = 'expired';
        expiredCount++;
      } else if (daysLeft <= withinDays) {
        severity = 'expiring_soon';
        expiringSoonCount++;
      } else {
        continue;
      }

      warnings.push({
        companyId: company.id,
        companyShortName,
        companyRole,
        registrationId: reg.id,
        authorityLabel: reg.authorityLabel,
        regNo: reg.regNo?.trim() ?? '',
        validUntil: targetKey,
        daysLeft,
        severity
      });
    }
  }

  warnings.sort((a, b) => {
    const sevDiff = (a.severity === 'expired' ? 0 : 1) - (b.severity === 'expired' ? 0 : 1);
    if (sevDiff !== 0) return sevDiff;
    if (a.daysLeft !== b.daysLeft) return a.daysLeft - b.daysLeft;
    const compDiff = a.companyShortName.localeCompare(b.companyShortName);
    if (compDiff !== 0) return compDiff;
    return a.authorityLabel.localeCompare(b.authorityLabel);
  });

  return { warnings, expiredCount, expiringSoonCount };
}

/** Plain-English countdown label for a registration expiry warning. */
export function formatExpiryCountdown(daysLeft: number): string {
  if (daysLeft < -1) return `Expired ${Math.abs(daysLeft)} days ago`;
  if (daysLeft === -1) return 'Expired yesterday';
  if (daysLeft === 0) return 'Expires today';
  if (daysLeft === 1) return 'Expires tomorrow';
  return `Expires in ${daysLeft} days`;
}
