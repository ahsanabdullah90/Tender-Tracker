/** App-level state helpers: the saved section, legacy key migration and network status validation. */
import type { Section } from '../AppShell';
import type { NetworkStatus } from '../../../shared/types';

export function isValidNetworkStatus(data: unknown): data is NetworkStatus {
  if (!data || typeof data !== 'object') return false;
  const state = (data as Partial<NetworkStatus>).state;
  return state === 'online' || state === 'degraded' || state === 'offline';
}

export type TendersView = 'today' | 'inbox' | 'pipeline' | 'other';

const SECTION_KEY = 'tt_section';
const OLD_KEYS = ['tender_tracker_currentView', 'tender_tracker_sortBy', 'tender_tracker_isDark'];
const VALID_SECTIONS: Section[] = [
  'today',
  'alerts',
  'inbox',
  'pipeline',
  'studio',
  'vault',
  'portals',
  'keywords',
  'health',
  'tasks',
  'settings'
];

/**
 * Reads the saved section. New users start on Today; a saved section (or an older version's view key) is kept.
 * Migrates legacy 'sources' / 'data' keys and clears leftover keys from earlier versions.
 */
export function readSection(): Section {
  try {
    // The tray's amendment toast opens the app at ?section=alerts: honour it once, then tidy the address.
    const requested = new URLSearchParams(window.location.search).get('section');
    if (requested && VALID_SECTIONS.includes(requested as Section)) {
      localStorage.setItem(SECTION_KEY, requested);
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    }
    let saved = localStorage.getItem(SECTION_KEY);
    if (!saved) {
      const legacyView = localStorage.getItem('tender_tracker_currentView');
      saved = legacyView === 'kanban' ? 'pipeline' : legacyView ? 'inbox' : 'today';
      localStorage.setItem(SECTION_KEY, saved);
    }
    if (saved === 'sources') {
      saved = 'keywords';
      localStorage.setItem(SECTION_KEY, saved);
    } else if (saved === 'data') {
      saved = 'settings';
      localStorage.setItem(SECTION_KEY, saved);
    }
    for (const key of OLD_KEYS) localStorage.removeItem(key);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key.startsWith('sentinel_')) localStorage.removeItem(key);
    }
    return VALID_SECTIONS.includes(saved as Section) ? (saved as Section) : 'today';
  } catch {
    return 'today';
  }
}

/** Remembers the section for the next visit (best-effort when storage is unavailable). */
export function writeSection(section: Section): void {
  try {
    localStorage.setItem(SECTION_KEY, section);
  } catch {
    /* storage unavailable */
  }
}
