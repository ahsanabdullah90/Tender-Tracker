import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BackgroundTasksDashboardSnapshot,
  CancellableBackgroundTaskId,
  RunnableBackgroundTaskId
} from '../../../shared/backgroundTasks';
import type { ScanStatus } from '../../../shared/types';
import { errorMessageOf, useToast } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';

interface RunTaskResponse {
  success: boolean;
  started: boolean;
  reason?: string;
  snapshot: BackgroundTasksDashboardSnapshot;
}

export function useBackgroundTasks(scanStatus: ScanStatus) {
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<BackgroundTasksDashboardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<RunnableBackgroundTaskId | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await apiJson<BackgroundTasksDashboardSnapshot>('/api/system/tasks');
      if (!mountedRef.current) return;
      setSnapshot(data);
      setError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(errorMessageOf(err, 'Failed to load background tasks'));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  // Initial load and refresh when scanStatus changes.
  const scanKey = `${scanStatus.isScanning}:${scanStatus.completedPortals}:${scanStatus.docQueue?.isFetching ?? false}:${scanStatus.docQueue?.processing ?? 0}:${scanStatus.docQueue?.totalPending ?? 0}`;
  useEffect(() => {
    let cancelled = false;
    void apiJson<BackgroundTasksDashboardSnapshot>('/api/system/tasks')
      .then(data => {
        if (cancelled || !mountedRef.current) return;
        setSnapshot(data);
        setError(null);
      })
      .catch(err => {
        if (cancelled || !mountedRef.current) return;
        setError(errorMessageOf(err, 'Failed to load background tasks'));
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scanKey]);

  const isActiveOrQueued = Boolean(
    snapshot && (snapshot.summary.runningCount > 0 || snapshot.summary.queuedItemsCount > 0)
  );
  useEffect(() => {
    const intervalMs = isActiveOrQueued ? 3000 : 15000;
    const timer = window.setInterval(() => {
      void refresh();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isActiveOrQueued, refresh]);

  const runTask = useCallback(
    async (taskId: RunnableBackgroundTaskId) => {
      setBusyTaskId(taskId);
      try {
        const res = await apiMutate<RunTaskResponse>(`/api/system/tasks/${taskId}/run`, 'POST');
        if (!mountedRef.current) return;
        setSnapshot(res.snapshot);
        if (res.started) toast.success('Background task started');
        else if (res.reason) toast.info(res.reason);
      } catch (err) {
        toast.error(errorMessageOf(err, 'Could not start background task'));
      } finally {
        if (mountedRef.current) setBusyTaskId(null);
      }
    },
    [toast]
  );

  const cancelTask = useCallback(
    async (taskId: CancellableBackgroundTaskId) => {
      try {
        const res = await apiMutate<{
          cancelled: boolean;
          reason?: string;
          snapshot: BackgroundTasksDashboardSnapshot;
        }>(`/api/system/tasks/${taskId}/cancel`, 'POST');
        if (!mountedRef.current) return;
        setSnapshot(res.snapshot);
        if (res.cancelled) toast.info('Stopping after the current item');
        else if (res.reason) toast.info(res.reason);
      } catch (err) {
        toast.error(errorMessageOf(err, 'Could not stop the task'));
      }
    },
    [toast]
  );

  const retryFailedJob = useCallback(
    async (jobId: string) => {
      setBusyJobId(jobId);
      try {
        await apiMutate(`/api/system/ingest-jobs/${jobId}/retry`, 'POST');
        toast.success('Document job re-queued');
        await refresh();
      } catch (err) {
        toast.error(errorMessageOf(err, 'Could not re-queue job'));
      } finally {
        if (mountedRef.current) setBusyJobId(null);
      }
    },
    [refresh, toast]
  );

  const dismissFailedJob = useCallback(
    async (jobId: string) => {
      setBusyJobId(jobId);
      try {
        await apiMutate(`/api/system/ingest-jobs/${jobId}`, 'DELETE');
        toast.info('Failed job dismissed');
        await refresh();
      } catch (err) {
        toast.error(errorMessageOf(err, 'Could not dismiss job'));
      } finally {
        if (mountedRef.current) setBusyJobId(null);
      }
    },
    [refresh, toast]
  );

  return {
    snapshot,
    loading,
    error,
    busyTaskId,
    busyJobId,
    refresh,
    runTask,
    cancelTask,
    retryFailedJob,
    dismissFailedJob
  };
}
