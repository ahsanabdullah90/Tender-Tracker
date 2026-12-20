import { useCallback, useState } from 'react';
import { errorMessageOf, useToast } from '../ui';
import { apiMutate } from './apiClient';

interface RetryMissingReply {
  tenders: number;
  requeued: number;
}

/**
 * "Retry all missing" for one portal (DR-4): asks the server to put that portal's open tenders with failed or
 * retrying documents back in the queue, tells the operator what happened, then calls `onDone` so the numbers refresh.
 * Only the portal id is sent; the server picks the tenders itself.
 */
export function useRetryMissing(onDone?: () => void) {
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const retry = useCallback(
    async (portalId: string, portalName: string) => {
      setBusyId(portalId);
      try {
        const r = await apiMutate<RetryMissingReply>('/api/tenders/retry-missing-documents', 'POST', { portalId });
        toast.info(
          r.requeued > 0
            ? `Retrying documents for ${r.requeued} ${portalName} tender${r.requeued === 1 ? '' : 's'} in the background.`
            : `Nothing to retry for ${portalName}.`
        );
        onDone?.();
      } catch (err) {
        toast.error(errorMessageOf(err, `Could not retry ${portalName} documents`));
      } finally {
        setBusyId(null);
      }
    },
    [toast, onDone]
  );
  return { retry, busyId };
}
