import { useCallback, useEffect, useState } from 'react';
import type { KeyPosition, PersonnelMatchResult, TenderKeyPositions } from '../../../shared/personnelTypes';
import { asErrorLike } from '../../../shared/errors.js';
import { apiJson, apiMutate } from '../../utils/apiClient';

/** The RFP's key positions for one tender, the edit and AI-read actions, and the matched team. */
export function useKeyPositions(tenderId: string) {
  const [positions, setPositions] = useState<KeyPosition[]>([]);
  const [source, setSource] = useState<'ai' | 'manual'>('manual');
  const [match, setMatch] = useState<PersonnelMatchResult | null>(null);
  const [busy, setBusy] = useState<'read' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const load = useCallback(async () => {
    try {
      const [saved, matched] = await Promise.all([
        apiJson<TenderKeyPositions>(`/api/personnel/tender/${tenderId}/key-positions`),
        apiJson<PersonnelMatchResult>(`/api/personnel/tender/${tenderId}/match`)
      ]);
      setPositions(Array.isArray(saved?.positions) ? saved.positions : []);
      setSource(saved?.source === 'ai' ? 'ai' : 'manual');
      setMatch(Array.isArray(matched?.matches) ? matched : null);
      setDirty(false);
      setError(null);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not load the key positions.');
    }
  }, [tenderId]);

  // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
  useEffect(() => void load(), [load]);

  const edit = (next: KeyPosition[]) => {
    setPositions(next);
    setDirty(true);
  };

  const save = async () => {
    setBusy('save');
    try {
      await apiMutate(`/api/personnel/tender/${tenderId}/key-positions`, 'PUT', { positions });
      await load();
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not save the key positions.');
    } finally {
      setBusy(null);
    }
  };

  const readFromRfp = async () => {
    setBusy('read');
    try {
      await apiMutate(`/api/personnel/tender/${tenderId}/key-positions/extract`, 'POST', { force: true });
      await load();
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not read the key positions from the RFP.');
    } finally {
      setBusy(null);
    }
  };

  return { positions, source, match, busy, error, dirty, edit, save, readFromRfp };
}
