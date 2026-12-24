import { useCallback, useEffect, useState } from 'react';
import type { ClientsResponse, FoundViaAnswer } from '../../shared/clientTypes';
import { apiJson, apiMutate } from './apiClient';

export interface FoundViaInput {
  tender_id: string;
  answer: FoundViaAnswer;
  portal_id?: string;
  url?: string;
  note?: string;
}

export interface ClientSourceInput {
  kind: 'portal' | 'own_site';
  portal_id?: string;
  url?: string;
}

/** The client list (GET /api/clients, EX-4a) with the calls that change it. `null` until the first answer. */
export function useClients(enabled = true) {
  const [data, setData] = useState<ClientsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    apiJson<ClientsResponse>('/api/clients')
      .then(res => {
        if (!cancelled && Array.isArray(res?.clients)) setData(res);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load the client list.');
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const run = useCallback(async (url: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) => {
    setError(null);
    try {
      const res = await apiMutate<ClientsResponse>(url, method, body);
      if (Array.isArray(res?.clients)) setData(res);
      return true;
    } catch {
      setError('Could not save. Try again.');
      return false;
    }
  }, []);

  return {
    data,
    error,
    saveClient: (id: number, newspaperOnly: boolean, sources: ClientSourceInput[]) =>
      run(`/api/clients/${id}`, 'PUT', { newspaper_only: newspaperOnly, sources }),
    saveFoundVia: (input: FoundViaInput) => run('/api/clients/found-via', 'POST', input),
    removeClient: (id: number) => run(`/api/clients/${id}`, 'DELETE'),
    confirmSuggested: () => run('/api/clients/confirm-suggested', 'POST'),
    saveQuietDays: async (days: number) => {
      const ok = await run('/api/clients/quiet-days', 'PUT', { days });
      if (ok) setData(prev => (prev ? { ...prev, quietDays: days } : prev));
      return ok;
    }
  };
}
