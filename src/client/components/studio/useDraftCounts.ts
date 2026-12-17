import { useCallback, useEffect, useState } from 'react';
import { apiJson } from '../../utils/apiClient';

/** Saved draft documents per tender for the Studio list badges; `reload` after a draft is made or removed. */
export function useDraftCounts(refreshKey: string | null) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const reload = useCallback(() => {
    apiJson<{ counts?: Record<string, number> }>('/api/proposals/draft-counts')
      .then(data => setCounts(data?.counts ?? {}))
      .catch(() => {
        /* badges stay as they were; the Studio itself still works */
      });
  }, []);
  useEffect(() => {
    reload();
  }, [reload, refreshKey]);
  return { counts, reload };
}
