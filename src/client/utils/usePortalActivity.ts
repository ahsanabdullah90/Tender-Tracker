import { useEffect, useState } from 'react';
import type { PortalActivity } from '../../shared/portalHealth';
import { apiJson } from './apiClient';

/**
 * Per-portal activity and health (GET /api/portals/activity), fetched when `enabled` turns on and
 * again whenever `refreshKey` changes (e.g. after a scan finishes). `null` until the first answer;
 * a failed request keeps the last answer, since every screen treats the data as optional.
 */
export function usePortalActivity(enabled: boolean, refreshKey: unknown = null): PortalActivity[] | null {
  const [portals, setPortals] = useState<PortalActivity[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    apiJson<{ portals?: PortalActivity[] }>('/api/portals/activity')
      .then(data => {
        if (!cancelled && Array.isArray(data?.portals)) setPortals(data.portals);
      })
      .catch(() => {
        /* activity is an extra: the screens still work without it */
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, refreshKey]);
  return portals;
}
