import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AlsoInMap, ProfileList, ProfileSummary } from '../../../../shared/profileAdmin';
import { apiJson } from '../../../utils/apiClient';
import { getActiveProfileId, setActiveProfileId } from '../../../utils/profileContext';

interface ProfileState {
  profiles: ProfileSummary[];
  /** The profile this browser works in; null before the list loads, or when it could not be read. */
  activeId: string | null;
  /** Tenders the active profile holds that another profile also works on (empty with one profile). */
  alsoIn: AlsoInMap;
  /** Reloads the profile list (after one was added or renamed). */
  refresh: () => Promise<void>;
  /** Makes another profile this browser's active one. The page reloads so every screen starts from that profile. */
  switchTo: (id: string) => void;
}

const NO_PROFILES: ProfileState = {
  profiles: [],
  activeId: null,
  alsoIn: {},
  refresh: async () => {},
  switchTo: () => {}
};

const ProfileContext = createContext<ProfileState>(NO_PROFILES);

/** The profiles and the active one. Outside the provider (in tests) it reads as "no profiles", so nothing extra shows. */
export function useProfiles(): ProfileState {
  return useContext(ProfileContext);
}

function validList(value: unknown): value is ProfileList {
  return Boolean(value) && typeof value === 'object' && Array.isArray((value as ProfileList).profiles);
}

/**
 * Chooses this browser's profile before the app loads data (P-3). With two or more profiles the server refuses a request
 * that names none, so the app waits here until the stored profile is checked against the list (an unknown one falls back
 * to the default). If the list cannot be read, the app still starts and the server's own fallback applies.
 */
export function ProfileProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [activeId, setActive] = useState<string | null>(null);
  const [alsoIn, setAlsoIn] = useState<AlsoInMap>({});

  const refresh = useCallback(async () => {
    try {
      const list = await apiJson<ProfileList>('/api/profiles');
      if (!validList(list)) return;
      const stored = getActiveProfileId();
      const chosen = list.profiles.some(p => p.id === stored) ? stored : list.default_id;
      if (chosen) setActiveProfileId(chosen);
      setProfiles(list.profiles);
      setActive(chosen ?? null);
      if (list.profiles.length >= 2) {
        const map: AlsoInMap = await apiJson<AlsoInMap>('/api/profiles/also-in').catch(() => ({}) as AlsoInMap);
        setAlsoIn(map && typeof map === 'object' ? map : {});
      } else {
        setAlsoIn({});
      }
    } catch {
      /* an older server or no network: the app starts without the switcher */
    }
  }, []);

  // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
  useEffect(() => void refresh().finally(() => setReady(true)), [refresh]);

  const switchTo = useCallback((id: string) => {
    setActiveProfileId(id);
    window.location.reload();
  }, []);

  const value = useMemo(
    () => ({ profiles, activeId, alsoIn, refresh, switchTo }),
    [profiles, activeId, alsoIn, refresh, switchTo]
  );
  if (!ready) return null;
  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}
