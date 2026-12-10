import { useCallback, useEffect, useMemo } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { OpportunityStatus, Tender } from '../../../shared/types';
import type { TriageContext } from '../../../shared/triageTypes';
import { apiMutate } from '../../utils/apiClient';
import { errorMessageOf, type ToastApi } from '../../ui';
import { createCoalescer } from '../../utils/coalesce';

/** KPI refreshes after quick triage actions are merged into one request per window (CL-5). */
const KPI_REFRESH_COALESCE_MS = 2000;

export interface TenderActionDeps {
  setTenders: Dispatch<SetStateAction<Tender[]>>;
  fetchTenders: () => Promise<void>;
  fetchKpis: () => Promise<void>;
  fetchCorrigenda: () => Promise<void>;
  toast: ToastApi;
}

/** Tender actions shared by Today, Inbox, Pipeline and the stand-alone tender panel. */
export function useTenderActions({ setTenders, fetchTenders, fetchKpis, fetchCorrigenda, toast }: TenderActionDeps) {
  const kpiRefresh = useMemo(() => createCoalescer(() => void fetchKpis(), KPI_REFRESH_COALESCE_MS), [fetchKpis]);
  useEffect(() => () => kpiRefresh.cancel(), [kpiRefresh]);

  const patchTender = (tenderId: string, changes: Partial<Tender>) =>
    setTenders(prev => prev.map(t => (t.id === tenderId ? { ...t, ...changes } : t)));

  /** `context` (Inbox only) feeds the Track/Pass decision log; it never changes the move itself. */
  const updateStatus = async (tenderId: string, newStatus: OpportunityStatus, context?: TriageContext) => {
    try {
      await apiMutate(`/api/tenders/${tenderId}/status`, 'PATCH', { status: newStatus, ...context });
      // The local patch is enough: each screen filters by stage on the client, so a tender that
      // changed stage leaves the list without a full refetch (CL-5).
      patchTender(tenderId, { pipeline_status: newStatus });
      kpiRefresh.call();
    } catch (err) {
      console.error('Failed to update status:', err);
      throw err;
    }
  };

  const toggleBookmark = async (tenderId: string) => {
    try {
      const data = await apiMutate<{ is_bookmarked: number }>(`/api/tenders/${tenderId}/bookmark`, 'PATCH');
      patchTender(tenderId, { is_bookmarked: data.is_bookmarked });
    } catch (err) {
      console.error('Failed to toggle bookmark:', err);
      toast.error("Couldn't update the bookmark", errorMessageOf(err));
    }
  };

  const markViewed = async (tenderId: string) => {
    patchTender(tenderId, { viewed: 1 });
    try {
      await apiMutate(`/api/tenders/${tenderId}/viewed`, 'PATCH', { viewed: true });
    } catch {
      // Best-effort read state persistence
    }
  };

  const saveNotes = async (tenderId: string, notes: string): Promise<void> => {
    await apiMutate(`/api/tenders/${tenderId}/notes`, 'PATCH', { notes });
    patchTender(tenderId, { status_notes: notes });
  };

  const setResultDate = async (tenderId: string, date: string | null) => {
    try {
      await apiMutate(`/api/tenders/${tenderId}/result-date`, 'PATCH', { date });
      patchTender(tenderId, { result_expected_date: date });
    } catch (err) {
      console.error('Failed to set result date:', err);
      toast.error("Couldn't save the result date", errorMessageOf(err));
    }
  };

  const acknowledgeCorrigendum = async (logId: string) => {
    try {
      await apiMutate(`/api/corrigenda/${logId}/acknowledge`, 'POST');
      void fetchCorrigenda();
      void fetchKpis();
      void fetchTenders();
    } catch (err) {
      console.error('Failed to acknowledge corrigendum:', err);
      toast.error("Couldn't acknowledge the amendment", errorMessageOf(err));
    }
  };

  const tenderUpdated = (updated: Tender) => setTenders(prev => prev.map(t => (t.id === updated.id ? updated : t)));

  const tenderDeleted = useCallback(
    (deletedId: string) => {
      setTenders(prev => prev.filter(t => t.id !== deletedId));
      void fetchKpis();
    },
    [setTenders, fetchKpis]
  );

  return {
    updateStatus,
    toggleBookmark,
    markViewed,
    saveNotes,
    setResultDate,
    acknowledgeCorrigendum,
    tenderUpdated,
    tenderDeleted
  };
}
