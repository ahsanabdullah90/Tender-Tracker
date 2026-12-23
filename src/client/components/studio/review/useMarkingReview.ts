import { useCallback, useEffect, useState } from 'react';
import type { MarkingReviewState } from '../../../../shared/markingReviewTypes';
import { asErrorLike } from '../../../../shared/errors.js';
import { apiJson, apiMutate } from '../../../utils/apiClient';

function validState(value: unknown): value is MarkingReviewState {
  return Boolean(value) && typeof value === 'object' && Array.isArray((value as MarkingReviewState).history);
}

/** The marking-scheme review of one tender (S2): the newest saved review and the action that scores the draft. */
export function useMarkingReview(tenderId: string) {
  const [state, setState] = useState<MarkingReviewState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await apiJson<MarkingReviewState>(`/api/marking-review/tender/${tenderId}`);
      if (validState(next)) setState(next);
      setError(null);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not load the marking-scheme review.');
    }
  }, [tenderId]);

  // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
  useEffect(() => void load(), [load]);

  const run = async (force: boolean) => {
    setBusy(true);
    try {
      const next = await apiMutate<MarkingReviewState>(`/api/marking-review/tender/${tenderId}/run`, 'POST', { force });
      if (validState(next)) setState(next);
      setError(null);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not score the draft.');
    } finally {
      setBusy(false);
    }
  };

  return { state, busy, error, run };
}
