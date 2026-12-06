import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { OpportunityStatus, Tender } from '../../../shared/types';
import type { TriageContext } from '../../../shared/triageTypes';
import { apiMutate } from '../../utils/apiClient';
import { errorMessageOf, type ToastApi } from '../../ui';

export interface TenderActionDeps {
  setTenders: Dispatch<SetStateAction<Tender[]>>;
  fetchTenders: () => Promise<void>;
  fetchKpis: () => Promise<void>;
  fetchCorrigenda: () => Promise<void>;
  toast: ToastApi;
}

/** Tender actions shared by Today, Inbox, Pipeline and the stand-alone tender panel. */
export function useTenderActions({ setTenders, fetchTenders, fetchKpis, fetchCorrigenda, toast }: TenderActionDeps) {
  const patchTender = (tenderId: string, changes: Partial<Tender>) =>
    setTenders(prev => prev.map(t => (t.id === tenderId ? { ...t, ...changes } : t)));

  /** `context` (Inbox only) feeds the Track/Pass decision log; it never changes the move itself. */
  const updateStatus = async (tenderId: string, newStatus: OpportunityStatus, context?: TriageContext) => {
    try {
      await apiMutate(`/api/tenders/${tenderId}/status`, 'PATCH', { status: newStatus, ...context });
      patchTender(tenderId, { pipeline_status: newStatus });
      void fetchKpis();
      // Re-query so a tender that changed stage leaves the list it no longer belongs to.
      void fetchTenders();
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
