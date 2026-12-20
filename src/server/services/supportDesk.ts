import { getAppSetting, listSupportProblemRows, setAppSetting } from '../db/index.js';
import {
  SUPPORT_CONTACT_MAX,
  SUPPORT_ITEMS_PER_PORTAL,
  type SupportDeskResponse,
  type SupportProblemPortal
} from '../../shared/supportDesk.js';

/** `app_settings` key holding the Support Desk contact text (name, phone, e-mail: whatever the operator types). */
export const SUPPORT_CONTACT_KEY = 'support_desk_contact';

const DETAIL_MAX = 200;

/**
 * Error text safe to put in a report: web-address queries and fragments (they can carry tokens) are cut off,
 * anything that looks like a credential is hidden, control characters are dropped and the length is capped.
 */
export function cleanSupportDetail(raw: string | null | undefined): string {
  let text = String(raw ?? '')
    // oxlint-disable-next-line no-control-regex -- control characters are dropped on purpose
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1')
    .replace(
      /\b(authorization|bearer|token|password|passwd|secret|api[_-]?key|cookie)\b\s*[:=]?\s*(?:(?:bearer|basic)\s+)?\S+/gi,
      '$1 [hidden]'
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > DETAIL_MAX) text = `${text.slice(0, DETAIL_MAX - 1)}…`;
  return text;
}

export function getSupportContact(): string {
  return getAppSetting(SUPPORT_CONTACT_KEY) ?? '';
}

/** Saves the contact (trimmed, capped); an empty text clears it. Returns what was saved. */
export function setSupportContact(text: string): string {
  const clean = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SUPPORT_CONTACT_MAX);
  setAppSetting(SUPPORT_CONTACT_KEY, clean || null);
  return clean;
}

/** Problems the app cannot fix itself, grouped by portal (most affected first), plus the saved contact. */
export function getSupportDesk(): SupportDeskResponse {
  const byPortal = new Map<string, SupportProblemPortal>();
  for (const row of listSupportProblemRows()) {
    let group = byPortal.get(row.portal_id);
    if (!group) {
      group = { portalId: row.portal_id, portalName: row.portal_name || row.portal_id, total: 0, items: [] };
      byPortal.set(row.portal_id, group);
    }
    group.total += 1;
    if (group.items.length < SUPPORT_ITEMS_PER_PORTAL) {
      group.items.push({
        tenderId: row.id,
        reference: row.reference_no,
        title: row.title,
        state: row.doc_state,
        detail: cleanSupportDetail(row.doc_state_detail),
        since: row.doc_state_at
      });
    }
  }
  const problems = [...byPortal.values()].sort((a, b) => b.total - a.total || a.portalName.localeCompare(b.portalName));
  return { contact: getSupportContact(), problems };
}
