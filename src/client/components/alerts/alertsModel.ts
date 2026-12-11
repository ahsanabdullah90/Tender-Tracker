/** Pure helpers for the Alerts screen (unit-tested, no React). */
import type { AlertChangeDecision, AlertFieldChange } from '../../../shared/alerts';

/** SQLite stores "YYYY-MM-DD HH:MM:SS" in UTC; show it as Pakistan time. */
export function formatAlertTime(value: string | null | undefined): string {
  if (!value) return '';
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  const ms = new Date(iso).getTime();
  if (isNaN(ms)) return value;
  return new Date(ms).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Karachi'
  });
}

export interface ChangeDraft {
  apply: boolean;
  /** The edited value; empty means "as proposed". */
  value: string;
}

export function initialDrafts(changes: AlertFieldChange[]): Record<string, ChangeDraft> {
  return Object.fromEntries(changes.map(c => [c.field, { apply: true, value: '' }]));
}

/** The accept request: only lines the operator unticked or corrected. */
export function toDecisions(changes: AlertFieldChange[], drafts: Record<string, ChangeDraft>): AlertChangeDecision[] {
  const out: AlertChangeDecision[] = [];
  for (const change of changes) {
    const draft = drafts[change.field];
    if (!draft) continue;
    const value = draft.value.trim();
    if (!draft.apply) out.push({ field: change.field, apply: false });
    else if (value && value !== change.new_value) out.push({ field: change.field, value });
  }
  return out;
}
