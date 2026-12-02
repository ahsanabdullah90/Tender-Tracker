/** Pure helpers for the Portals tab: portal health bucketing and URL input normalisation. */
import type { PortalHealth } from '../../../../shared/types';
import { isPortalOffline } from '../../../utils/format';

export type PortalState = 'working' | 'verify' | 'offline';

export const PORTAL_STATE_ORDER: PortalState[] = ['verify', 'offline', 'working'];

export function portalState(p: PortalHealth): PortalState {
  if (p.status === 'hitl_required') return 'verify';
  if (isPortalOffline(p)) return 'offline';
  return 'working';
}

export function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}
