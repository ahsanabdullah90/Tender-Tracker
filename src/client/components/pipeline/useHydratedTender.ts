import { useEffect, useMemo, useState } from 'react';
import type { Tender } from '../../../shared/types';
import { apiJson } from '../../utils/apiClient';

/**
 * Hydrates heavy detail fields (`bid_brief`, `structured_summary`, `gap_report`) from
 * `GET /api/tenders/:id` when a Pipeline card or an Inbox row is opened from a `fields=summary` list (CL-4, D4-1).
 */
export function useHydratedTender(summaryTender: Tender | null, enabled: boolean) {
  const [full, setFull] = useState<Tender | null>(null);
  const summaryId = summaryTender?.id ?? null;
  // A background change to the open tender (a new brief or Summary) bumps `updated_at`: fetch it again.
  const summaryStamp = summaryTender?.updated_at ?? null;

  useEffect(() => {
    if (!enabled || !summaryId) return;
    const controller = new AbortController();
    apiJson<Tender>(`/api/tenders/${encodeURIComponent(summaryId)}`, { signal: controller.signal })
      .then(data => {
        if (data && data.id === summaryId && typeof data.title === 'string') {
          setFull(data);
        }
      })
      .catch(() => {
        /* summary tender stays visible if hydration is aborted or unavailable */
      });
    return () => controller.abort();
  }, [summaryId, summaryStamp, enabled]);

  // Memoised so the merged object keeps its identity until the list row or the fetched tender changes.
  const tender: Tender | null = useMemo(
    () =>
      !summaryTender
        ? null
        : enabled && full && full.id === summaryTender.id
          ? {
              ...full,
              ...summaryTender,
              bid_brief: summaryTender.bid_brief ?? full.bid_brief,
              structured_summary: summaryTender.structured_summary ?? full.structured_summary,
              gap_report: summaryTender.gap_report ?? full.gap_report
            }
          : summaryTender,
    [summaryTender, full, enabled]
  );

  const updateHydrated = (next: Tender) => {
    setFull(prev => (prev?.id === next.id || summaryId === next.id ? next : prev));
  };

  return { tender, updateHydrated };
}
