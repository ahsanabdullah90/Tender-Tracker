import { useCallback, useEffect, useState } from 'react';
import type { FirmPerson, PersonnelDraft } from '../../../../../shared/personnelTypes';
import { asErrorLike } from '../../../../../shared/errors.js';
import { apiJson, apiMutate } from '../../../../utils/apiClient';

/** What the person form sends; `level` empty means "detect from the degree text". */
export interface PersonFormValues {
  id?: string;
  company_id: string;
  full_name: string;
  degrees: Array<{ title: string; level: string }>;
  total_years: number | null;
  languages: string[];
  availability: string;
  cv_item_id: string | null;
  source_card_id: string | null;
  confirmed: boolean;
  notes: string;
  roles: Array<{
    title: string;
    organization: string;
    project: string;
    start_date: string | null;
    end_date: string | null;
  }>;
}

/** People of one company, the drafts the CV cards suggest, and the save, confirm and delete actions. */
export function usePersonnel(companyId: string | null) {
  const [people, setPeople] = useState<FirmPerson[]>([]);
  const [drafts, setDrafts] = useState<PersonnelDraft[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!companyId) {
      setPeople([]);
      setDrafts([]);
      return;
    }
    setLoading(true);
    try {
      const [list, suggestions] = await Promise.all([
        apiJson<FirmPerson[]>(`/api/personnel?companyId=${encodeURIComponent(companyId)}`),
        apiJson<PersonnelDraft[]>(`/api/personnel/suggestions?companyId=${encodeURIComponent(companyId)}`)
      ]);
      setPeople(Array.isArray(list) ? list : []);
      setDrafts(Array.isArray(suggestions) ? suggestions : []);
      setError(null);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not load the personnel list.');
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
  useEffect(() => void reload(), [reload]);

  const run = useCallback(
    async <T>(action: () => Promise<T>, failure: string): Promise<T | null> => {
      try {
        const result = await action();
        setError(null);
        await reload();
        return result;
      } catch (errCaught) {
        setError(asErrorLike(errCaught)?.message || failure);
        return null;
      }
    },
    [reload]
  );

  const save = (values: PersonFormValues) =>
    run(() => apiMutate<FirmPerson>('/api/personnel', 'POST', values), 'Could not save this person.');
  const setConfirmed = (id: string, confirmed: boolean) =>
    run(
      () => apiMutate<FirmPerson>(`/api/personnel/${id}/confirm`, 'POST', { confirmed }),
      'Could not update this person.'
    );
  const remove = (id: string) =>
    run(() => apiMutate<{ success: boolean }>(`/api/personnel/${id}`, 'DELETE'), 'Could not delete this person.');

  return { people, drafts, loading, error, save, setConfirmed, remove };
}
