import type { OpportunityStatus, PortalHealth } from '../../shared/types';

export {
  DEFAULT_USD_TO_PKR_RATE,
  formatPkrCompact,
  parseEstimatedValue,
  parseEstimatedValueToPkr
} from '../../shared/currency';

export function asList<T>(value: unknown): T[] {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value || '[]');
    } catch {
      return [];
    }
  }
  return (value as T[]) || [];
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

/** Turns a stored code such as `statutory_proof` into sentence-case text: "Statutory proof". */
export function humanizeCode(code: string): string {
  const text = code.replace(/_/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/**
 * Matched keywords are stored as data with a marker prefix: `✨` for a semantic (meaning-based)
 * match and `🔍` / `#` for other match kinds. The interface shows the marker as an icon instead.
 */
export function isSemanticKeyword(keyword: string): boolean {
  return keyword.startsWith('✨');
}

/** The keyword text without its stored marker prefix. */
export function keywordText(keyword: string): string {
  return keyword.replace(/^[✨🔍#\s]+/u, '').trim();
}

/**
 * The app's one date style, "9 Dec 2026" (day first, month in words, so it can't be misread as
 * 12 Sep). Shown in Pakistan time. Returns `fallback` for a missing or unreadable date.
 */
export function formatDate(value: string | number | Date | null | undefined, fallback = ''): string {
  if (value === null || value === undefined || value === '') return fallback;
  const d = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(d.getTime())) return fallback;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi' });
}

/** "9 Dec 2026, 09:28" in Pakistan time, the date style of `formatDate` plus the time. */
export function formatDateTime(value: string | number | Date | null | undefined, fallback = ''): string {
  if (value === null || value === undefined || value === '') return fallback;
  const d = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(d.getTime())) return fallback;
  return d.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Karachi'
  });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatMegabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(2);
}

export function formatRelativeAge(
  iso: string | null | undefined,
  options?: { prefix?: string; empty?: string; compactHours?: boolean }
): string {
  if (!iso) return options?.empty ?? 'Never';
  const parsedMs = new Date(iso).getTime();
  if (!Number.isFinite(parsedMs)) return options?.empty ?? 'Never';
  const diffMs = Date.now() - parsedMs;
  let core: string;
  if (options?.compactHours) {
    const hours = Math.round(diffMs / 3_600_000);
    core = hours <= 0 ? 'just now' : `${hours}h ago`;
  } else {
    const mins = Math.round(diffMs / 60_000);
    if (mins < 1) core = 'just now';
    else if (mins < 60) core = `${mins} min ago`;
    else if (mins < 1440) core = `${Math.round(mins / 60)} h ago`;
    else core = `${Math.round(mins / 1440)} days ago`;
  }
  return options?.prefix ? `${options.prefix} ${core}` : core;
}

export function isPortalOffline(p: PortalHealth): boolean {
  return p.status === 'selector_broken' || p.status === 'error' || p.access_mode === 'offline_broken';
}

/** Working = scanned at least once and not blocked; a never-checked portal is "Not checked yet" (UI-3). */
export function isPortalWorking(p: PortalHealth): boolean {
  return Boolean(p.last_scan_at) && p.status !== 'hitl_required' && !isPortalOffline(p);
}

/** Pipeline status as the board names it (the OneDrive stage folder names), for chips outside the board. */
export function pipelineStatusLabel(status: OpportunityStatus): string {
  if (status === 'Under Review') return 'To Be Decided';
  if (status === 'Preparing Bid') return 'In Progress';
  if (status === 'Submitted') return 'Applied';
  if (status === 'New Opportunity') return 'New';
  return status;
}
