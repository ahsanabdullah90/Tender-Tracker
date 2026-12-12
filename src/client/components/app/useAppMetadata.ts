import { useCallback, useEffect, useState } from 'react';
import type { CorrigendumLog, DomainTrack, KpiStats, PortalHealth } from '../../../shared/types';
import type { PriorityModelStatus } from '../../../shared/priorityModel';
import { apiJson } from '../../utils/apiClient';
import { errorMessageOf, type ToastApi } from '../../ui';
import type { VaultWarning } from '../today/todayData';

const EMPTY_KPIS: KpiStats = {
  totalTracked: 0,
  closingSoon: 0,
  inPipeline: 0,
  unackCorrigenda: 0,
  totalPortals: 0,
  onlinePortals: 0,
  hitlRequiredCount: 0
};

/**
 * Tracks, portals, amendments, KPIs and Firm Vault warnings. Loaded once on mount; filter
 * changes do not re-fetch them. Each fetcher reports a failed refresh with one shared toast.
 */
export function useAppMetadata(toast: ToastApi) {
  const [tracks, setTracks] = useState<DomainTrack[]>([]);
  const [portals, setPortals] = useState<PortalHealth[]>([]);
  const [corrigenda, setCorrigenda] = useState<CorrigendumLog[]>([]);
  const [kpiStats, setKpiStats] = useState<KpiStats>(EMPTY_KPIS);
  const [vaultWarningCount, setVaultWarningCount] = useState<number>(0);
  const [vaultWarnings, setVaultWarnings] = useState<VaultWarning[]>([]);
  const [priorityModel, setPriorityModel] = useState<PriorityModelStatus | null>(null);

  // One shared toast id so a server outage shows a single message, not one per request.
  const reportRefreshFailure = useCallback(
    (err: unknown) =>
      toast.error("Couldn't refresh data", `${errorMessageOf(err)} Some information may be out of date.`, {
        id: 'refresh-failed'
      }),
    [toast]
  );

  const fetchTracks = useCallback(async () => {
    try {
      setTracks(await apiJson<DomainTrack[]>('/api/tracks'));
    } catch (err) {
      console.error('Failed to fetch tracks:', err);
      reportRefreshFailure(err);
    }
  }, [reportRefreshFailure]);

  const fetchPortals = useCallback(async () => {
    try {
      setPortals(await apiJson<PortalHealth[]>('/api/portals'));
    } catch (err) {
      console.error('Failed to fetch portals:', err);
      reportRefreshFailure(err);
    }
  }, [reportRefreshFailure]);

  const fetchCorrigenda = useCallback(async () => {
    try {
      setCorrigenda(await apiJson<CorrigendumLog[]>('/api/corrigenda'));
    } catch (err) {
      console.error('Failed to fetch corrigenda:', err);
      reportRefreshFailure(err);
    }
  }, [reportRefreshFailure]);

  const fetchKpis = useCallback(async () => {
    try {
      setKpiStats(await apiJson<KpiStats>('/api/kpis'));
    } catch (err) {
      console.error('Failed to fetch KPIs:', err);
      reportRefreshFailure(err);
    }
  }, [reportRefreshFailure]);

  const fetchVaultWarnings = useCallback(async () => {
    try {
      const res = await apiJson<{ expiringStatutoryCards?: VaultWarning[] }>('/api/vault/warnings');
      const list = Array.isArray(res?.expiringStatutoryCards) ? res.expiringStatutoryCards : [];
      setVaultWarnings(list);
      setVaultWarningCount(list.length);
    } catch {
      /* best-effort: the Firm Vault page reports its own load errors */
    }
  }, []);

  const fetchPriorityModel = useCallback(async () => {
    try {
      const res = await apiJson<PriorityModelStatus>('/api/system/priority-model');
      if (res && typeof res.active === 'boolean' && res.weights) {
        setPriorityModel(res);
      }
    } catch {
      /* best-effort: falls back to DEFAULT_PRIORITY_WEIGHTS */
    }
  }, []);

  // Initial metadata load (runs once on mount; filter changes do not re-fetch tracks/portals/corrigenda/kpis)
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void fetchTracks();
    void fetchPortals();
    void fetchCorrigenda();
    void fetchKpis();
    void fetchVaultWarnings();
    void fetchPriorityModel();
  }, [fetchTracks, fetchPortals, fetchCorrigenda, fetchKpis, fetchVaultWarnings, fetchPriorityModel]);

  return {
    tracks,
    portals,
    corrigenda,
    kpiStats,
    vaultWarnings,
    vaultWarningCount,
    setVaultWarningCount,
    priorityModel,
    setPriorityModel,
    fetchTracks,
    fetchPortals,
    fetchCorrigenda,
    fetchKpis,
    fetchVaultWarnings,
    fetchPriorityModel
  };
}
