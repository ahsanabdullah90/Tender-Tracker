import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ProfileRules } from '../../../shared/profileAdmin';
import type { FitSpendReport } from '../../../shared/profileSpend';
import { apiJson, apiMutate } from '../../utils/apiClient';

/**
 * The active profile's own exclusion rules and today's fit-check spend, loaded once at the top of the app (P-4a) so
 * the Keywords tab, the AI Tools page and the Inbox banner share one request each. Outside the provider (component
 * tests) nothing is loaded and the three parts show nothing.
 */
export interface ProfileSettings {
  rules: ProfileRules | null;
  spend: FitSpendReport | null;
  /** Saves some of the rules and returns the server's message; throws when the save fails. */
  saveRules: (patch: Partial<ProfileRules>) => Promise<string>;
}

const EMPTY: ProfileSettings = { rules: null, spend: null, saveRules: async () => 'Not available here.' };

export const ProfileSettingsContext = createContext<ProfileSettings>(EMPTY);

export function ProfileSettingsProvider({ children }: { children: ReactNode }) {
  const [rules, setRules] = useState<ProfileRules | null>(null);
  const [spend, setSpend] = useState<FitSpendReport | null>(null);

  const load = useCallback(() => {
    // Both are optional extras: when a request fails the parts that need them simply stay hidden.
    apiJson<{ rules?: ProfileRules }>('/api/profile-rules')
      .then(data => {
        if (data?.rules) setRules(data.rules);
      })
      .catch(() => {
        /* rules panel stays hidden */
      });
    apiJson<FitSpendReport>('/api/ai/fit-spend')
      .then(data => {
        if (data && Array.isArray(data.profiles)) setSpend(data);
      })
      .catch(() => {
        /* spend warning stays hidden */
      });
  }, []);

  useEffect(() => {
    load();
    // The spend moves while the app is open: look again whenever the operator comes back to this window.
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);

  const saveRules = useCallback(async (patch: Partial<ProfileRules>) => {
    const result = await apiMutate<{ rules: ProfileRules; message?: string }>('/api/profile-rules', 'PUT', patch);
    setRules(result.rules);
    return result.message ?? 'Rules saved.';
  }, []);

  const value = useMemo<ProfileSettings>(() => ({ rules, spend, saveRules }), [rules, spend, saveRules]);
  return <ProfileSettingsContext.Provider value={value}>{children}</ProfileSettingsContext.Provider>;
}

export function useProfileSettings(): ProfileSettings {
  return useContext(ProfileSettingsContext);
}
