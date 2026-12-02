import { useCallback, useEffect, useState } from 'react';
import type { SessionLogMeta } from '../../../shared/types';
import { Tabs } from '../../ui';
import { apiJson } from '../../utils/apiClient';
import { AiSettingsPanel } from './AiSettingsPanel';
import { AppearanceSection } from './AppearanceSection';
import { AlertsExportPanel } from './AlertsExportPanel';
import { BackupEntry, SettingsSubTab, SourcesScreenProps, StorageSummary } from './shared';
import { StorageLogsPanel } from './StorageLogsPanel';

/** Coordinates Settings & Data subtabs (`AI & Quotas`, `Alerts & Export`, `Storage & Logs`). */
export function DataTab({
  onClearInbox,
  onEraseAll,
  initialSubTab
}: Pick<SourcesScreenProps, 'onClearInbox' | 'onEraseAll'> & { initialSubTab?: SettingsSubTab }) {
  const [subTab, setSubTab] = useState<SettingsSubTab>(initialSubTab || 'ai');
  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [sessionLogs, setSessionLogs] = useState<SessionLogMeta[]>([]);
  const [storage, setStorage] = useState<StorageSummary | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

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
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <AppearanceSection />
      {loadError && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-lg bg-danger-soft px-4 py-3 text-sm font-medium text-danger"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => setLoadError(null)}
            className="cursor-pointer text-sm font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}
      {message && (
        <div
          role="status"
          className="flex items-center justify-between rounded-lg bg-accent-soft px-4 py-3 font-medium text-accent"
        >
          {message}
          <button
            type="button"
            onClick={() => setMessage(null)}
            className="cursor-pointer text-sm font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <Tabs
        label="Settings and data sections"
        value={subTab}
        onChange={setSubTab}
        items={[
          { id: 'ai', label: 'AI & Quotas', controls: 'settings-panel-ai' },
          { id: 'alerts', label: 'Alerts & Export', controls: 'settings-panel-alerts' },
          { id: 'storage', label: 'Storage & Logs', controls: 'settings-panel-storage' }
        ]}
      />

      <div id="settings-panel-ai" role="tabpanel" aria-label="AI & Quotas" hidden={subTab !== 'ai'}>
        <AiSettingsPanel storage={storage} onStorageChange={setStorage} onMessage={setMessage} onReload={load} />
      </div>

      <div id="settings-panel-alerts" role="tabpanel" aria-label="Alerts & Export" hidden={subTab !== 'alerts'}>
        <AlertsExportPanel storage={storage} onMessage={setMessage} onReload={load} />
      </div>

      <div id="settings-panel-storage" role="tabpanel" aria-label="Storage & Logs" hidden={subTab !== 'storage'}>
        <StorageLogsPanel
          storage={storage}
          backups={backups}
          sessionLogs={sessionLogs}
          onClearInbox={onClearInbox}
          onEraseAll={onEraseAll}
          onMessage={setMessage}
          onReload={load}
        />
      </div>
    </div>
  );
}
