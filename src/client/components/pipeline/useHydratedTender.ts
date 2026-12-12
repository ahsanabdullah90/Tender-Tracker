import { useEffect, useState } from 'react';
import type { Tender } from '../../../shared/types';
import { apiJson } from '../../utils/apiClient';

/**
 * Hydrates heavy detail fields (`bid_brief`, `structured_summary`, `gap_report`) from
 * `GET /api/tenders/:id` when a Pipeline card is opened from a `fields=summary` list (CL-4).
 */
export function useHydratedTender(summaryTender: Tender | null, enabled: boolean) {
  const [full, setFull] = useState<Tender | null>(null);
  const summaryId = summaryTender?.id ?? null;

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
  }, [summaryId, enabled]);

  const tender: Tender | null = !summaryTender
    ? null
    : enabled && full && full.id === summaryTender.id
      ? {
          ...full,
          ...summaryTender,
          bid_brief: summaryTender.bid_brief ?? full.bid_brief,
          structured_summary: summaryTender.structured_summary ?? full.structured_summary,
          gap_report: summaryTender.gap_report ?? full.gap_report
        }
      : summaryTender;

  const updateHydrated = (next: Tender) => {
    setFull(prev => (prev?.id === next.id || summaryId === next.id ? next : prev));
  };

  return { tender, updateHydrated };
}
