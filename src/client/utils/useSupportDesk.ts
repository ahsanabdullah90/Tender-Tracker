import { useEffect, useState } from 'react';
import type { SupportDeskResponse } from '../../shared/supportDesk';
import { apiJson } from './apiClient';

/**
 * Document problems the app cannot fix itself, and the saved Support Desk contact (GET /api/system/support-desk),
 * fetched when `enabled` turns on and again whenever `refreshKey` changes. `null` until the first answer; a failed
 * request keeps the last answer, since every screen treats the notice as optional.
 */
export function useSupportDesk(enabled: boolean, refreshKey: unknown = null): SupportDeskResponse | null {
  const [data, setData] = useState<SupportDeskResponse | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    apiJson<SupportDeskResponse>('/api/system/support-desk')
      .then(res => {
        if (!cancelled && res && Array.isArray(res.problems)) setData(res);
      })
      .catch(() => {
        /* the notice is an extra: the screens still work without it */
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, refreshKey]);
  return data;
}
