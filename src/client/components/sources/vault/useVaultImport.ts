import { useCallback, useEffect, useRef, useState } from 'react';
import type { VaultImportJobState, VaultImportPreview } from '../../../../shared/vaultOnboardingTypes';
import { asErrorLike } from '../../../../shared/errors';
import { apiJson, apiMutate } from '../../../utils/apiClient';
import { useLatestRef } from '../../../utils/hooks';

const POLL_MS = 2000;

export type VaultImportBusy = 'preview' | 'start' | 'cancel' | null;

export interface VaultImportController {
  job: VaultImportJobState | null;
  preview: VaultImportPreview | null;
  busy: VaultImportBusy;
  error: string | null;
  running: boolean;
  checkFolder: (folderPath: string, companyId?: string) => Promise<void>;
  start: () => Promise<void>;
  cancel: () => Promise<void>;
  dismissPreview: () => void;
}

/**
 * Firm Vault folder import (F-8): check the folder, start the background run, follow its progress and stop it.
 * `onFinished` runs once when a run that was going ends, so the lists can reload.
 */
export function useVaultImport(onFinished: (job: VaultImportJobState) => void): VaultImportController {
  const [job, setJob] = useState<VaultImportJobState | null>(null);
  const [preview, setPreview] = useState<VaultImportPreview | null>(null);
  const [busy, setBusy] = useState<VaultImportBusy>(null);
  const [error, setError] = useState<string | null>(null);
  const finishedRef = useLatestRef(onFinished);
  const wasRunning = useRef(false);
  const running = job?.status === 'running' || job?.status === 'cancelling';

  const applyJob = useCallback(
    (next: VaultImportJobState) => {
      const nowRunning = next.status === 'running' || next.status === 'cancelling';
      const ended = wasRunning.current && !nowRunning;
      wasRunning.current = nowRunning;
      setJob(next);
      if (ended) finishedRef.current(next);
    },
    [finishedRef]
  );

  // Pick up a run that is already going (for example after leaving the Vault tab and coming back).
  useEffect(() => {
    let cancelled = false;
    void apiJson<VaultImportJobState>('/api/vault/import-folder/status')
      .then(next => {
        if (!cancelled) applyJob(next);
      })
      .catch(() => {
        /* status is optional on first load; the next poll or action reports real errors */
      });
    return () => {
      cancelled = true;
    };
  }, [applyJob]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      void apiJson<VaultImportJobState>('/api/vault/import-folder/status')
        .then(applyJob)
        .catch(() => {
          /* a missed poll is retried on the next tick */
        });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, applyJob]);

  const checkFolder = useCallback(async (folderPath: string, companyId?: string) => {
    setBusy('preview');
    setError(null);
    setPreview(null);
    try {
      const res = await apiMutate<VaultImportPreview & { success: boolean }>(
        '/api/vault/import-folder/preview',
        'POST',
        {
          folderPath,
          ...(companyId ? { companyId } : {})
        }
      );
      setPreview(res);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not check the folder.');
    } finally {
      setBusy(null);
    }
  }, []);

  const start = useCallback(async () => {
    if (!preview) return;
    setBusy('start');
    setError(null);
    try {
      const res = await apiMutate<{ success: boolean; job: VaultImportJobState }>('/api/vault/import-folder', 'POST', {
        folderPath: preview.folderPath,
        companyId: preview.companyId
      });
      setPreview(null);
      applyJob(res.job);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not start the import.');
    } finally {
      setBusy(null);
    }
  }, [preview, applyJob]);

  const cancel = useCallback(async () => {
    setBusy('cancel');
    try {
      const res = await apiMutate<{ success: boolean; job: VaultImportJobState }>(
        '/api/vault/import-folder/cancel',
        'POST'
      );
      applyJob(res.job);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not stop the import.');
    } finally {
      setBusy(null);
    }
  }, [applyJob]);

  const dismissPreview = useCallback(() => setPreview(null), []);

  return { job, preview, busy, error, running, checkFolder, start, cancel, dismissPreview };
}
