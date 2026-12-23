import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { CircleCheck, CircleDot } from 'lucide-react';
import type { SessionLogMeta } from '../../../shared/types';
import { apiJson } from '../../utils/apiClient';
import { useResetOnChange } from '../../utils/hooks';
import { AiSettingsPanel } from './AiSettingsPanel';
import { AppearanceSection } from './AppearanceSection';
import { GeneralSettingsSection } from './GeneralSettingsSection';
import { SupportDeskSection } from './SupportDeskSection';
import { AlertsExportPanel } from './AlertsExportPanel';
import { BidFoldersPanel } from './BidFoldersPanel';
import { OneDriveSyncSection } from './OneDriveSyncSection';
import { DangerZonePanel } from './DangerZonePanel';
import { BackupEntry, SETTINGS_SECTIONS_CLASS, SettingsSubTab, SourcesScreenProps, StorageSummary } from './shared';
import { StorageLogsPanel } from './StorageLogsPanel';
import { Notice } from '../../ui/panels';
import { ProfilesSection } from '../shell/profile/ProfilesSection';

/** Settings sections in order. Sections that save as you change them have no unsaved state. */
const SECTIONS: { id: SettingsSubTab; label: string; savesInstantly: boolean }[] = [
  { id: 'general', label: 'General', savesInstantly: true },
  { id: 'appearance', label: 'Appearance', savesInstantly: true },
  { id: 'ai', label: 'AI Tools', savesInstantly: false },
  { id: 'alerts', label: 'Alerts & export', savesInstantly: true },
  { id: 'onedrive', label: 'OneDrive folders', savesInstantly: true },
  { id: 'storage', label: 'Storage & logs', savesInstantly: true },
  { id: 'danger', label: 'Danger zone', savesInstantly: true }
];

/**
 * Settings & Data. One tablist that is a row of tabs on smaller windows and a left sub-nav from
 * 1280px (xl). Sections with forms report unsaved changes, shown in the nav and above the section.
 */
export function DataTab({
  onClearInbox,
  onEraseAll,
  onPriorityModelChange,
  initialSubTab
}: Pick<SourcesScreenProps, 'onClearInbox' | 'onEraseAll' | 'onPriorityModelChange'> & {
  initialSubTab?: SettingsSubTab;
}) {
  const [subTab, setSubTab] = useState<SettingsSubTab>(initialSubTab || 'ai');
  useResetOnChange(initialSubTab, next => {
    if (next) setSubTab(next);
  });

  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [sessionLogs, setSessionLogs] = useState<SessionLogMeta[]>([]);
  const [storage, setStorage] = useState<StorageSummary | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Partial<Record<SettingsSubTab, boolean>>>({});
  const tabRefs = useRef<Partial<Record<SettingsSubTab, HTMLButtonElement | null>>>({});

  const markAiDirty = useCallback((d: boolean) => setDirty(prev => (prev.ai === d ? prev : { ...prev, ai: d })), []);

  const load = useCallback(async () => {
    try {
      const [bData, sData] = await Promise.all([
        apiJson<BackupEntry[]>('/api/backups'),
        apiJson<StorageSummary>('/api/storage')
      ]);
      setBackups(bData);
      setStorage(sData);
      setLoadError(null);
      if (Array.isArray(sData.session_logs)) {
        setSessionLogs(sData.session_logs);
      }
    } catch (err) {
      console.error('Failed to load data settings:', err);
      setLoadError('Failed to load settings and storage summary from the server.');
    }
  }, []);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void load();
  }, [load]);

  const select = (id: SettingsSubTab, focus = false) => {
    setSubTab(id);
    if (focus) tabRefs.current[id]?.focus();
  };

  const onTabKeyDown = (e: KeyboardEvent) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const i = SECTIONS.findIndex(s => s.id === subTab);
    const n = SECTIONS.length;
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? n - 1
          : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
            ? (i - 1 + n) % n
            : (i + 1) % n;
    select(SECTIONS[next].id, true);
  };

  const current = SECTIONS.find(s => s.id === subTab) ?? SECTIONS[1];
  const panel = (id: SettingsSubTab, children: ReactNode) => {
    return (
      <div id={`settings-panel-${id}`} role="tabpanel" aria-labelledby={`settings-tab-${id}`} hidden={subTab !== id}>
        {children}
      </div>
    );
  };

  return (
    <div className="xl:grid xl:grid-cols-[13rem_minmax(0,1fr)] xl:items-start xl:gap-8">
      <div
        role="tablist"
        aria-label="Settings and data sections"
        onKeyDown={onTabKeyDown}
        className="mb-4 flex gap-6 overflow-x-auto border-b border-line xl:sticky xl:top-0 xl:mb-0 xl:flex-col xl:gap-0.5 xl:overflow-visible xl:border-b-0"
      >
        {SECTIONS.map(s => {
          const on = s.id === subTab;
          const unsaved = Boolean(dirty[s.id]);
          return (
            <button
              key={s.id}
              ref={el => {
                tabRefs.current[s.id] = el;
              }}
              id={`settings-tab-${s.id}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={`settings-panel-${s.id}`}
              tabIndex={on ? 0 : -1}
              onClick={() => select(s.id)}
              className={`relative flex flex-none cursor-pointer items-center gap-2 whitespace-nowrap py-2.5 text-sm font-semibold text-ink-muted hover:text-ink aria-[selected=true]:text-ink after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-transparent aria-[selected=true]:after:border-accent forced-colors:aria-[selected=true]:after:border-[Highlight] xl:rounded-lg xl:px-3 xl:after:hidden xl:hover:bg-surface-2 xl:aria-[selected=true]:bg-accent-soft xl:aria-[selected=true]:text-accent ${
                s.id === 'danger' ? 'xl:mt-4 xl:border-t xl:border-line xl:pt-4 xl:text-danger' : ''
              }`}
            >
              {s.label}
              {unsaved && (
                <span className="inline-flex items-center" title="Unsaved changes">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-warn" />
                  <span className="sr-only">(unsaved changes)</span>
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="min-w-0 space-y-4">
        {loadError && (
          <Notice tone="danger" onDismiss={() => setLoadError(null)}>
            {loadError}
          </Notice>
        )}
        {message && (
          // Pinned to the top of the scrolling page, so a save far down a section still shows its result (CL-10).
          <Notice className="sticky top-0 z-10 shadow-sm" onDismiss={() => setMessage(null)}>
            {message}
          </Notice>
        )}

        {current.id !== 'danger' && (
          <p
            data-testid="settings-save-state"
            className={`flex items-center gap-1.5 text-xs ${dirty[current.id] ? 'text-warn' : 'text-ink-muted'}`}
          >
            {dirty[current.id] ? (
              <>
                <CircleDot aria-hidden="true" className="h-3.5 w-3.5" /> Unsaved changes in {current.label}. Use the
                section&apos;s Save button to keep them.
              </>
            ) : (
              <>
                <CircleCheck aria-hidden="true" className="h-3.5 w-3.5 text-ok" />
                {current.savesInstantly ? 'Changes here are saved as you make them.' : 'All changes saved.'}
              </>
            )}
          </p>
        )}

        {panel(
          'general',
          <>
            <GeneralSettingsSection active={subTab === 'general'} onMessage={setMessage} />
            <SupportDeskSection active={subTab === 'general'} onMessage={setMessage} />
            <ProfilesSection />
          </>
        )}
        {panel('appearance', <AppearanceSection />)}
        {panel(
          'ai',
          <AiSettingsPanel
            storage={storage}
            onStorageChange={setStorage}
            onMessage={setMessage}
            onReload={load}
            onDirtyChange={markAiDirty}
            onPriorityModelChange={onPriorityModelChange}
          />
        )}
        {panel('alerts', <AlertsExportPanel storage={storage} onMessage={setMessage} onReload={load} />)}
        {panel(
          'onedrive',
          <div className={SETTINGS_SECTIONS_CLASS}>
            <BidFoldersPanel active={subTab === 'onedrive'} onMessage={setMessage} />
            <OneDriveSyncSection active={subTab === 'onedrive'} onMessage={setMessage} onReload={load} />
          </div>
        )}
        {panel(
          'storage',
          <StorageLogsPanel
            storage={storage}
            backups={backups}
            sessionLogs={sessionLogs}
            onMessage={setMessage}
            onReload={load}
          />
        )}
        {panel(
          'danger',
          <DangerZonePanel onClearInbox={onClearInbox} onEraseAll={onEraseAll} onMessage={setMessage} onReload={load} />
        )}
      </div>
    </div>
  );
}
