/**
 * The Health page ("is the app itself all right?"): what the server gathers (GET /api/health/report) and the pure
 * rules that turn each fact into green, amber or red. The tray's daily notice reads the same rules, so the page and
 * the notice always agree.
 */
import type { PortalActivity } from './portalHealth.js';

/** `muted` means "nothing to judge yet" (never red or amber). */
export type HealthTone = 'ok' | 'warn' | 'danger' | 'muted';

export type HealthSectionId =
  'portals' | 'documents' | 'ai' | 'backup' | 'sync' | 'disk' | 'database' | 'stops' | 'clients' | 'restore';

export interface HealthSection {
  id: HealthSectionId;
  title: string;
  tone: HealthTone;
  /** One plain sentence with the figures. */
  line: string;
}

export interface HealthPortalRow {
  id: string;
  name: string;
  tone: HealthTone;
  /** The portal health label, e.g. "Blocked" or "Healthy". */
  label: string;
  line: string;
  lastGoodScanAt: string | null;
  /** UP-3b: the "Layout changed?" alarm is raised, so the page offers to accept the new layout. */
  layoutAlarm: boolean;
}

export interface HealthAiConnection {
  id: string;
  name: string;
  /** Whether a key is saved. The key itself never leaves the server, not even masked. */
  hasKey: boolean;
}

/** The saved result of the daily `PRAGMA quick_check`. */
export interface QuickCheckResult {
  at: string;
  ok: boolean;
  /** SQLite's first complaint, or null when the check passed. */
  detail: string | null;
}

/** UP-8: the last monthly restore drill on the newest backup. Counts only, never file names. */
export interface RestoreDrillResult {
  at: string;
  ok: boolean;
  /** Why it failed, or null. */
  detail: string | null;
  /** The bundle that was tried, and when it was made. */
  backup: string;
  backupAt: string;
  tenders: number;
  liveTenders: number;
  /** Saved files the copy's database lists that came back, and those that did not. */
  files: number;
  missingFiles: number;
}

/** UP-10: the last error nothing caught, after which the app closed and restarted (data/last-crash.json). */
export interface CrashRecord {
  at: string;
  kind: 'uncaughtException' | 'unhandledRejection';
  /** The cause, with secrets removed. */
  message: string;
  stack: string | null;
}

/** Everything the rules read. Times are ISO strings or SQLite UTC timestamps. */
export interface HealthFacts {
  nowMs: number;
  portals: PortalActivity[];
  /** Portal ids whose block is red (the statutory boards). */
  keyPortalIds: readonly string[];
  documents: { waiting: number; processing: number; failed: number; oldestWaitingAt: string | null };
  ai: { connections: HealthAiConnection[]; spentTodayUsd: number; capUsd: number; capReached: boolean };
  lastBackupAt: string | null;
  lastSyncAt: string | null;
  disk: { freeBytes: number; totalBytes: number } | null;
  quickCheck: QuickCheckResult | null;
  lastCrash: CrashRecord | null;
  /** EX-4a: the client list, and the names of the clients that have gone quiet. */
  clients?: { total: number; quiet: string[] };
  /** UP-8: null when no drill has run yet. */
  restoreDrill?: RestoreDrillResult | null;
}

export interface HealthReport {
  generatedAt: string;
  /** The worst tone of all sections. */
  overall: HealthTone;
  sections: HealthSection[];
  portals: HealthPortalRow[];
  aiConnections: HealthAiConnection[];
}

/** The tray's daily notice: at most one per Pakistan day, only while something is red. */
export interface HealthNotice {
  day: string;
  line: string;
}

const HOUR_MS = 3_600_000;
const GB = 1024 ** 3;

const HEALTH_LIMITS = {
  /** A blocked statutory board turns red once its last good scan is this old. */
  keyPortalBlockedHours: 24,
  /** Red when no portal at all had a good scan for this long. */
  noGoodScanHours: 48,
  documentWaitWarnHours: 48,
  backupWarnHours: 36,
  backupDangerHours: 72,
  syncWarnHours: 7 * 24,
  diskWarnBytes: 10 * GB,
  diskDangerBytes: 2 * GB,
  quickCheckWarnHours: 72,
  /** A drill older than this means the monthly run has not been happening. */
  restoreDrillWarnHours: 45 * 24,
  /** An unexpected stop this recent shows amber; after that it stays listed in green. */
  crashWarnHours: 24
} as const;

const TONE_RANK: Record<HealthTone, number> = { danger: 3, warn: 2, ok: 1, muted: 0 };

function worstTone(tones: readonly HealthTone[]): HealthTone {
  return tones.reduce<HealthTone>((worst, t) => (TONE_RANK[t] > TONE_RANK[worst] ? t : worst), 'muted');
}

/** Hours since a stored time, or null when it is missing or unreadable. SQLite timestamps are read as UTC. */
export function hoursSince(value: string | null, nowMs: number): number | null {
  if (!value) return null;
  const ms = Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? Math.max(0, (nowMs - ms) / HOUR_MS) : null;
}

function ageText(hours: number): string {
  if (hours < 1) return 'less than an hour ago';
  if (hours < 48) return `${Math.floor(hours)} hour${Math.floor(hours) === 1 ? '' : 's'} ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function portalRow(p: PortalActivity, f: HealthFacts): HealthPortalRow {
  const age = hoursSince(p.lastGoodScanAt, f.nowMs);
  const red =
    p.health.state === 'blocked' &&
    f.keyPortalIds.includes(p.portal_id) &&
    (age === null || age >= HEALTH_LIMITS.keyPortalBlockedHours);
  return {
    id: p.portal_id,
    name: p.portal_name,
    tone: red ? 'danger' : p.health.tone === 'danger' ? 'warn' : p.health.tone,
    label: p.health.label,
    line: p.health.line,
    lastGoodScanAt: p.lastGoodScanAt,
    layoutAlarm: Boolean(p.layout_changed_at)
  };
}

function portalsSection(rows: HealthPortalRow[], nowMs: number): HealthSection {
  const base = { id: 'portals', title: 'Portals' } as const;
  if (!rows.length) return { ...base, tone: 'muted', line: 'No portals are being tracked.' };
  const ages = rows.map(r => hoursSince(r.lastGoodScanAt, nowMs)).filter((h): h is number => h !== null);
  if (!ages.length) return { ...base, tone: 'muted', line: 'No portal has been scanned yet.' };
  const newest = Math.min(...ages);
  if (newest >= HEALTH_LIMITS.noGoodScanHours) {
    return { ...base, tone: 'danger', line: `The last good scan of any portal was ${ageText(newest)}.` };
  }
  const red = rows.filter(r => r.tone === 'danger');
  const amber = rows.filter(r => r.tone === 'warn');
  if (red.length) {
    const names = red.length <= 2 ? red.map(r => r.name).join(' and ') : count(red.length, 'main portal');
    return { ...base, tone: 'danger', line: `${names} blocked. Last good scan of any portal: ${ageText(newest)}.` };
  }
  if (amber.length) {
    return {
      ...base,
      tone: 'warn',
      line: `${amber.length} of ${rows.length} portals need a look. Last good scan: ${ageText(newest)}.`
    };
  }
  return { ...base, tone: 'ok', line: `No portal needs attention. Last good scan: ${ageText(newest)}.` };
}

function documentsSection(d: HealthFacts['documents'], nowMs: number): HealthSection {
  const base = { id: 'documents', title: 'Document queue' } as const;
  const failed = d.failed > 0 ? ` ${count(d.failed, 'download')} failed in the past.` : '';
  if (d.waiting + d.processing === 0) return { ...base, tone: 'ok', line: `Nothing is waiting.${failed}` };
  const age = hoursSince(d.oldestWaitingAt, nowMs);
  const slow = age !== null && age >= HEALTH_LIMITS.documentWaitWarnHours;
  return {
    ...base,
    tone: slow ? 'warn' : 'ok',
    line: `${d.waiting} waiting, ${d.processing} downloading now.${slow ? ` The oldest was queued ${ageText(age)}.` : ''}${failed}`
  };
}

function aiSection(ai: HealthFacts['ai']): HealthSection {
  const base = { id: 'ai', title: 'AI connections' } as const;
  const withKey = ai.connections.filter(c => c.hasKey).length;
  if (!withKey) return { ...base, tone: 'warn', line: 'No AI key is saved, so the AI features are off.' };
  const cap = ai.capUsd > 0 ? ` The daily limit is $${ai.capUsd.toFixed(2)} (Claude is not counted).` : '';
  const spent = `${count(withKey, 'connection')} with a key. Spent today: $${ai.spentTodayUsd.toFixed(2)}.`;
  return ai.capReached
    ? { ...base, tone: 'warn', line: `${spent} The daily limit of $${ai.capUsd.toFixed(2)} is used up.` }
    : { ...base, tone: 'ok', line: `${spent}${cap}` };
}

function backupSection(lastBackupAt: string | null, nowMs: number): HealthSection {
  const base = { id: 'backup', title: 'Last backup' } as const;
  const age = hoursSince(lastBackupAt, nowMs);
  if (age === null) return { ...base, tone: 'danger', line: 'There is no backup yet.' };
  const tone: HealthTone =
    age >= HEALTH_LIMITS.backupDangerHours ? 'danger' : age >= HEALTH_LIMITS.backupWarnHours ? 'warn' : 'ok';
  return { ...base, tone, line: `The newest daily backup was made ${ageText(age)}.` };
}

function syncSection(lastSyncAt: string | null, nowMs: number): HealthSection {
  const base = { id: 'sync', title: 'OneDrive sync' } as const;
  const age = hoursSince(lastSyncAt, nowMs);
  if (age === null) return { ...base, tone: 'muted', line: 'This PC has not synced through OneDrive.' };
  return {
    ...base,
    tone: age >= HEALTH_LIMITS.syncWarnHours ? 'warn' : 'ok',
    line: `The last sync was ${ageText(age)}.`
  };
}

function diskSection(disk: HealthFacts['disk']): HealthSection {
  const base = { id: 'disk', title: 'Free disk space' } as const;
  if (!disk) return { ...base, tone: 'muted', line: 'Windows did not report the free space.' };
  const tone: HealthTone =
    disk.freeBytes < HEALTH_LIMITS.diskDangerBytes
      ? 'danger'
      : disk.freeBytes < HEALTH_LIMITS.diskWarnBytes
        ? 'warn'
        : 'ok';
  const gb = (n: number) => (n / GB).toFixed(n < 10 * GB ? 1 : 0);
  return { ...base, tone, line: `${gb(disk.freeBytes)} GB free of ${gb(disk.totalBytes)} GB.` };
}

function databaseSection(check: QuickCheckResult | null, nowMs: number): HealthSection {
  const base = { id: 'database', title: 'Database check' } as const;
  const age = hoursSince(check?.at ?? null, nowMs);
  if (!check || age === null) return { ...base, tone: 'muted', line: 'The daily check has not run yet.' };
  if (!check.ok) {
    return {
      ...base,
      tone: 'danger',
      line: `The check found a problem ${ageText(age)}. Take a safety copy first, then restore a backup in Settings & data.`
    };
  }
  return {
    ...base,
    tone: age >= HEALTH_LIMITS.quickCheckWarnHours ? 'warn' : 'ok',
    line: `No damage found. Checked ${ageText(age)}.`
  };
}

function restoreSection(drill: RestoreDrillResult | null, nowMs: number): HealthSection {
  const base = { id: 'restore', title: 'Restore drill' } as const;
  const age = hoursSince(drill?.at ?? null, nowMs);
  if (!drill || age === null) return { ...base, tone: 'muted', line: 'No backup has been test-restored yet.' };
  if (!drill.ok) {
    return { ...base, tone: 'danger', line: `The newest backup did not restore, ${ageText(age)}: ${drill.detail}` };
  }
  const passed = `A test restore ${ageText(age)} worked: ${count(drill.tenders, 'tender')} and ${count(drill.files, 'saved file')}.`;
  if (drill.missingFiles > 0) {
    const missing = count(drill.missingFiles, 'file the app lists is', 'files the app lists are');
    return { ...base, tone: 'warn', line: `${passed} ${missing} not in the backup.` };
  }
  if (drill.tenders < drill.liveTenders / 2) {
    return { ...base, tone: 'warn', line: `${passed} The app now holds ${count(drill.liveTenders, 'tender')}.` };
  }
  if (age > HEALTH_LIMITS.restoreDrillWarnHours) return { ...base, tone: 'warn', line: passed };
  return { ...base, tone: 'ok', line: passed };
}

function stopsSection(crash: CrashRecord | null, nowMs: number): HealthSection {
  const base = { id: 'stops', title: 'Unexpected stops' } as const;
  const age = hoursSince(crash?.at ?? null, nowMs);
  if (!crash || age === null) return { ...base, tone: 'ok', line: 'No unexpected stop has been recorded.' };
  const what = `The cause: ${crash.message}`;
  if (age < HEALTH_LIMITS.crashWarnHours) {
    return {
      ...base,
      tone: 'warn',
      line: `The app stopped unexpectedly ${ageText(age)} and restarted by itself. ${what}`
    };
  }
  return { ...base, tone: 'ok', line: `The last unexpected stop was ${ageText(age)}. ${what}` };
}

/** Amber at most: a quiet client is something to look into, not a fault, so it never raises the tray notice. */
function clientsSection(c: NonNullable<HealthFacts['clients']>): HealthSection {
  const base = { id: 'clients', title: 'Quiet clients' } as const;
  if (!c.total) return { ...base, tone: 'muted', line: 'No clients are listed yet.' };
  if (!c.quiet.length) return { ...base, tone: 'ok', line: `None of ${count(c.total, 'client')} has gone quiet.` };
  const names = c.quiet.length <= 3 ? c.quiet.join(', ') : `${c.quiet.slice(0, 3).join(', ')} and others`;
  return {
    ...base,
    tone: 'warn',
    line: `${count(c.quiet.length, 'client has', 'clients have')} sent nothing new for a while: ${names}.`
  };
}

export function deriveHealthReport(f: HealthFacts): HealthReport {
  const portals = f.portals
    .map(p => portalRow(p, f))
    .sort((a, b) => TONE_RANK[b.tone] - TONE_RANK[a.tone] || a.name.localeCompare(b.name));
  const sections = [
    portalsSection(portals, f.nowMs),
    documentsSection(f.documents, f.nowMs),
    aiSection(f.ai),
    backupSection(f.lastBackupAt, f.nowMs),
    syncSection(f.lastSyncAt, f.nowMs),
    diskSection(f.disk),
    databaseSection(f.quickCheck, f.nowMs),
    stopsSection(f.lastCrash, f.nowMs),
    ...(f.clients ? [clientsSection(f.clients)] : []),
    ...(f.restoreDrill === undefined ? [] : [restoreSection(f.restoreDrill, f.nowMs)])
  ];
  return {
    generatedAt: new Date(f.nowMs).toISOString(),
    overall: worstTone(sections.map(s => s.tone)),
    sections,
    portals,
    aiConnections: f.ai.connections
  };
}

/** The tray sentence for the red sections, or null when nothing is red. */
export function healthNoticeLine(report: HealthReport): string | null {
  const red = report.sections.filter(s => s.tone === 'danger');
  if (!red.length) return null;
  if (red.length === 1) return `${red[0].title}: ${red[0].line}`;
  return `${red.length} things need attention: ${red.map(s => s.title.toLowerCase()).join(', ')}.`;
}
