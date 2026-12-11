import { useCallback, useEffect, useState } from 'react';
import type { AlertChangeDecision, TenderAlert } from '../../../shared/alerts';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { errorMessageOf, type ToastApi } from '../../ui';

export type AlertsFilter = 'pending' | 'done';
type LoadState = 'loading' | 'loaded' | 'error';

interface DecisionResponse {
  alert: TenderAlert;
  refreshQueued?: boolean;
}

/**
 * Alerts list for one filter, the selected alert and the accept / reject actions. `onChanged`
 * refreshes what else shows alerts (sidebar badge, tender markers, tender lists).
 */
export function useAlerts(options: {
  filter: AlertsFilter;
  focusTenderId?: string | null;
  onChanged: () => void;
  toast: ToastApi;
}) {
  const { filter, focusTenderId, onChanged, toast } = options;
  const [alerts, setAlerts] = useState<TenderAlert[]>([]);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (): Promise<TenderAlert[]> => {
    try {
      const res = await apiJson<{ alerts: TenderAlert[] }>(`/api/alerts?status=${filter}`);
      const list = Array.isArray(res?.alerts) ? res.alerts : [];
      setAlerts(list);
      setLoadState('loaded');
      return list;
    } catch (err) {
      console.error('Failed to load alerts:', err);
      setLoadState('error');
      return [];
    }
  }, [filter]);

  useEffect(() => {
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    setLoadState('loading');
    void load().then(list => {
      if (cancelled) return;
      const focused = focusTenderId ? list.find(a => a.tender_id === focusTenderId) : undefined;
      setSelectedId(prev => focused?.id ?? (list.some(a => a.id === prev) ? prev : (list[0]?.id ?? null)));
    });
    return () => {
      cancelled = true;
    };
  }, [load, focusTenderId]);

  /** After a decision the next alert in the list is selected, so a run of alerts can be worked down. */
  const afterDecision = useCallback(
    async (decidedId: string) => {
      const index = alerts.findIndex(a => a.id === decidedId);
      const list = await load();
      const next = list.filter(a => a.id !== decidedId);
      setSelectedId(next[Math.min(Math.max(index, 0), next.length - 1)]?.id ?? null);
      onChanged();
    },
    [alerts, load, onChanged]
  );

  const accept = useCallback(
    async (alert: TenderAlert, changes: AlertChangeDecision[] = []) => {
      setBusyId(alert.id);
      try {
        const res = await apiMutate<DecisionResponse>(`/api/alerts/${alert.id}/accept`, 'POST', { changes });
        toast.success(
          'Change accepted',
          res.refreshQueued
            ? 'Saved to the tender. Documents, summary, fit and forms are refreshing in the background.'
            : 'Saved to the tender.'
        );
        await afterDecision(alert.id);
      } catch (err) {
        toast.error("Couldn't accept the change", errorMessageOf(err));
      } finally {
        setBusyId(null);
      }
    },
    [afterDecision, toast]
  );

  const reject = useCallback(
    async (alert: TenderAlert) => {
      setBusyId(alert.id);
      try {
        const res = await apiMutate<DecisionResponse>(`/api/alerts/${alert.id}/reject`, 'POST');
        toast.info('Change rejected', res.alert?.decision_note ?? 'The tender was left unchanged.');
        await afterDecision(alert.id);
      } catch (err) {
        toast.error("Couldn't reject the change", errorMessageOf(err));
      } finally {
        setBusyId(null);
      }
    },
    [afterDecision, toast]
  );

  const selected = alerts.find(a => a.id === selectedId) ?? null;
  return { alerts, loadState, selected, setSelectedId, busyId, accept, reject, reload: load };
}
