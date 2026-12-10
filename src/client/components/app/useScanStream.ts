import { useEffect, useRef, useState } from 'react';
import type { ScanStatus } from '../../../shared/types';
import { apiMutate } from '../../utils/apiClient';
import { createCoalescer } from '../../utils/coalesce';
import { useLatestRef } from '../../utils/hooks';
import { restoredInThisTab } from '../../utils/restoreSignal';
import { errorMessageOf, type ToastApi } from '../../ui';

export interface ScanStreamRefreshers {
  fetchTenders: () => Promise<void>;
  fetchPortals: () => Promise<void>;
  fetchCorrigenda: () => Promise<void>;
  fetchKpis: () => Promise<void>;
  fetchNetworkStatus: () => Promise<void>;
}

const IDLE_SCAN: ScanStatus = {
  isScanning: false,
  currentPortal: null,
  progressPercent: 0,
  completedPortals: 0,
  totalPortals: 0,
  newTendersFound: 0,
  corrigendaFound: 0,
  lastScanTimestamp: null
};

/**
 * Scan status from the server-sent event stream (/api/scan/stream), which stays open across
 * filter and screen changes, plus starting a scan. Live data is reloaded only when a scan
 * finishes or background documents update tenders; a `data_restored` event offers a reload.
 */
export function useScanStream(refreshers: ScanStreamRefreshers, toast: ToastApi) {
  const [scanStatus, setScanStatus] = useState<ScanStatus>(IDLE_SCAN);
  const refreshersRef = useLatestRef(refreshers);
  const toastRef = useLatestRef(toast);
  const wasScanningRef = useRef(false);

  useEffect(() => {
    const eventSource = new EventSource('/api/scan/stream');
    // Background document jobs can send documents_updated in quick bursts; refresh at most
    // once per 1.5 s window instead of once per event.
    const documentsRefresh = createCoalescer(() => {
      void refreshersRef.current.fetchTenders();
      void refreshersRef.current.fetchKpis();
      void refreshersRef.current.fetchCorrigenda();
    }, 1500);

    eventSource.onmessage = event => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === 'data_restored') {
          // A backup restore replaced the database (in this or another tab): offer a reload.
          if (!restoredInThisTab()) {
            toastRef.current.info('Data restored from a backup', 'Reload to see the restored data.', {
              id: 'data-restored',
              durationMs: 10 * 60_000,
              action: { label: 'Reload', onClick: () => window.location.reload() }
            });
          }
          return;
        }
        const statusData: ScanStatus = payload.status || payload;

        // Keep the old object when nothing changed, so an idle progress tick re-renders nothing (CL-2).
        setScanStatus(prev => (JSON.stringify(prev) === JSON.stringify(statusData) ? prev : statusData));

        const wasScanning = wasScanningRef.current;
        wasScanningRef.current = Boolean(statusData.isScanning);
        const r = refreshersRef.current;

        // Reload live datasets only on scan transitions or when background documents update tenders
        if (payload.type === 'documents_updated') {
          documentsRefresh.call();
        } else if (
          wasScanning &&
          payload.type !== 'doc_queue_progress' &&
          !statusData.isScanning &&
          statusData.completedPortals > 0
        ) {
          documentsRefresh.cancel(); // the full refresh below covers it
          void r.fetchTenders();
          void r.fetchPortals();
          void r.fetchCorrigenda();
          void r.fetchKpis();
          void r.fetchNetworkStatus();
        } else if (statusData.pausedReason) {
          void r.fetchNetworkStatus();
        }
      } catch (err) {
        console.error('SSE JSON parse error:', err);
      }
    };

    eventSource.onerror = err => {
      console.warn('SSE connection closed or re-connecting:', err);
    };

    return () => {
      documentsRefresh.cancel();
      eventSource.close();
    };
  }, [refreshersRef, toastRef]);

  const runScan = async (portalId?: string, depth?: 'quick' | 'deep') => {
    try {
      setScanStatus(prev => ({ ...prev, isScanning: true }));
      const status = await apiMutate<ScanStatus>('/api/scan/start', 'POST', {
        portalId,
        ...(depth ? { depth } : {})
      });
      setScanStatus(prev => ({ ...status, docQueue: status.docQueue ?? prev.docQueue }));
      if (!status.isScanning && status.pausedReason) {
        void refreshersRef.current.fetchNetworkStatus();
      }
    } catch (err) {
      console.error('Failed to trigger scan:', err);
      toast.error("Couldn't start the scan", errorMessageOf(err), { id: 'scan-start' });
      setScanStatus(prev => ({ ...prev, isScanning: false }));
    }
  };

  return { scanStatus, runScan };
}
