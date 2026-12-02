import { useCallback, useEffect, useRef, useState } from 'react';
import type { NetworkStatus } from '../../../shared/types';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { useLatestRef } from '../../utils/hooks';
import { isValidNetworkStatus } from './appState';

/**
 * Network health monitor: polls every 60 s, on window focus, and re-checks on browser
 * online/offline transitions. `onRecovered` runs when a manual or browser-triggered check
 * finds the connection back online after it was degraded or offline.
 */
export function useNetworkMonitor(onRecovered: () => void) {
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null);
  const [checkingNetwork, setCheckingNetwork] = useState<boolean>(false);
  const networkStatusRef = useRef<NetworkStatus | null>(null);
  const checkingNetworkRef = useRef<boolean>(false);
  const onRecoveredRef = useLatestRef(onRecovered);

  const fetchNetworkStatus = useCallback(async () => {
    try {
      const data = await apiJson<unknown>('/api/system/network');
      if (isValidNetworkStatus(data)) {
        networkStatusRef.current = data;
        setNetworkStatus(data);
      }
    } catch {
      // Best-effort background network poll
    }
  }, []);

  const recheckNetwork = useCallback(async () => {
    if (checkingNetworkRef.current) return;
    checkingNetworkRef.current = true;
    setCheckingNetwork(true);
    try {
      const data = await apiMutate<unknown>('/api/system/network/check', 'POST');
      if (isValidNetworkStatus(data)) {
        const prevState = networkStatusRef.current?.state;
        networkStatusRef.current = data;
        setNetworkStatus(data);
        if (data.state === 'online' && prevState && prevState !== 'online') {
          onRecoveredRef.current();
        }
      }
    } catch {
      // Best-effort manual probe
    } finally {
      checkingNetworkRef.current = false;
      setCheckingNetwork(false);
    }
  }, [onRecoveredRef]);

  const recheckNetworkRef = useLatestRef(recheckNetwork);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void fetchNetworkStatus();
    const timer = setInterval(() => {
      void fetchNetworkStatus();
    }, 60_000);
    const onBrowserNetworkChange = () => {
      void recheckNetworkRef.current();
    };
    const onWindowFocus = () => {
      void fetchNetworkStatus();
    };
    window.addEventListener('online', onBrowserNetworkChange);
    window.addEventListener('offline', onBrowserNetworkChange);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', onBrowserNetworkChange);
      window.removeEventListener('offline', onBrowserNetworkChange);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [fetchNetworkStatus, recheckNetworkRef]);

  return { networkStatus, checkingNetwork, fetchNetworkStatus, recheckNetwork };
}
