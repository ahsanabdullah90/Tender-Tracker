import { useEffect, useState } from 'react';
import { Download, RotateCw } from 'lucide-react';
import { Button, Chip } from '../../ui';
import { apiJson } from '../../utils/apiClient';
import { DataSection, DigestAlertCounts, Field, StorageSummary, SETTINGS_SECTIONS_CLASS } from './shared';
import { FxRateSection, ToastAlertsSection } from './AlertSettingsSections';
import { withProfileQuery } from '../../utils/profileContext';

interface AlertsExportPanelProps {
  storage: StorageSummary | null;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
}

/** Settings panel for closing alert counts, desktop toast notifications, Excel CSV exports, and FX rate. */
export function AlertsExportPanel({ storage, onMessage, onReload }: AlertsExportPanelProps) {
  const [scope, setScope] = useState('all');
  const [digestSummary, setDigestSummary] = useState<DigestAlertCounts | null>(null);
  const [digestRefreshing, setDigestRefreshing] = useState(false);

  useEffect(() => {
    if (!storage?.digest) return;
    // oxlint-disable-next-line react/set-state-in-effect -- syncs alert count chips when storage summary reloads
    setDigestSummary(storage.digest.summary);
  }, [storage]);

  return (
    <div className={SETTINGS_SECTIONS_CLASS}>
      <DataSection
        title="Closing alerts summary"
        description="Live snapshot of tenders closing within 48 hours and unacknowledged corrigenda."
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          {digestSummary ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Chip tone={digestSummary.closingSoonCount > 0 ? 'warn' : 'ok'}>
                {digestSummary.closingSoonCount} closing within 48h
              </Chip>
              <Chip tone={digestSummary.unacknowledgedCorrigendaCount > 0 ? 'warn' : 'neutral'}>
                {digestSummary.unacknowledgedCorrigendaCount} unread corrigenda
              </Chip>
              <Chip tone="neutral">{digestSummary.newMatchesLast24hCount} new in 24h</Chip>
            </div>
          ) : (
            <span className="text-xs text-ink-muted">Loading alert counts…</span>
          )}
          <Button
            size="sm"
            disabled={digestRefreshing}
            onClick={async () => {
              setDigestRefreshing(true);
              try {
                const data = await apiJson<DigestAlertCounts>('/api/system/digest?hours=48');
                setDigestSummary({
                  closingSoonCount: data.closingSoonCount ?? 0,
                  unacknowledgedCorrigendaCount: data.unacknowledgedCorrigendaCount ?? 0,
                  newMatchesLast24hCount: data.newMatchesLast24hCount ?? 0
                });
              } catch {
                onMessage('Could not refresh closing alert counts.');
              } finally {
                setDigestRefreshing(false);
              }
            }}
          >
            <RotateCw aria-hidden="true" className={`h-4 w-4 ${digestRefreshing ? 'motion-safe:animate-spin' : ''}`} />
            {digestRefreshing ? 'Refreshing…' : 'Refresh counts'}
          </Button>
        </div>
      </DataSection>

      <ToastAlertsSection storage={storage} onMessage={onMessage} onReload={onReload} />

      <DataSection title="Export to Excel" description="Downloads a spreadsheet file you can open in Excel.">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="What to include">
            <select
              value={scope}
              onChange={e => setScope(e.target.value)}
              className="h-10 rounded-lg border border-line bg-surface px-3"
            >
              <option value="all">Everything</option>
              <option value="inbox">Inbox only</option>
              <option value="pipeline">Pipeline only</option>
            </select>
          </Field>
          <Button
            variant="primary"
            onClick={() => {
              window.location.href = withProfileQuery(`/api/export/csv?scope=${scope}`);
            }}
          >
            <Download className="h-4 w-4" /> Export
          </Button>
        </div>
      </DataSection>

      <FxRateSection storage={storage} onMessage={onMessage} onReload={onReload} />
    </div>
  );
}
