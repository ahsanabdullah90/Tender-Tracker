import { useEffect, useState } from 'react';
import { Download, RotateCw } from 'lucide-react';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { DataSection, DigestAlertCounts, Field, StorageSummary } from './shared';

interface AlertsExportPanelProps {
  storage: StorageSummary | null;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
}

/** Settings panel for Daily Digest webhook notifications and Excel CSV exports. */
export function AlertsExportPanel({
  storage,
  onMessage,
  onReload
}: AlertsExportPanelProps) {
  const [scope, setScope] = useState('all');
  const [digestForm, setDigestForm] = useState({
    enabled: false,
    webhookUrl: '',
    withinHours: 48
  });
  const [digestSummary, setDigestSummary] = useState<DigestAlertCounts | null>(null);
  const [queriedWithinHours, setQueriedWithinHours] = useState(48);
  const [digestDirty, setDigestDirty] = useState(false);
  const [digestSaving, setDigestSaving] = useState(false);
  const [digestRefreshing, setDigestRefreshing] = useState(false);

  useEffect(() => {
    if (!storage?.digest) return;
    if (!digestDirty) {
      setDigestForm({
        enabled: Boolean(storage.digest.settings.enabled),
        webhookUrl: storage.digest.settings.webhookUrl ?? '',
        withinHours: storage.digest.settings.withinHours ?? 48
      });
    }
    setDigestSummary(storage.digest.summary);
    setQueriedWithinHours(storage.digest.settings.withinHours ?? 48);
  }, [storage, digestDirty]);

  return (
    <div className="space-y-4">
      <DataSection
        title="Daily Digest & Closing Alerts"
        description="Track bids closing soon and unacknowledged corrigenda, with optional daily 08:00 PKT webhook delivery."
      >
        <div className="space-y-4">
          {digestSummary && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Chip tone={digestSummary.closingSoonCount > 0 ? 'warn' : 'ok'}>
                {digestSummary.closingSoonCount} closing within {queriedWithinHours}h
              </Chip>
              <Chip tone={digestSummary.unacknowledgedCorrigendaCount > 0 ? 'warn' : 'neutral'}>
                {digestSummary.unacknowledgedCorrigendaCount} unread corrigenda
              </Chip>
              <Chip tone="neutral">
                {digestSummary.newMatchesLast24hCount} new in 24h
              </Chip>
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium">
            <input
              type="checkbox"
              checked={digestForm.enabled}
              onChange={e => { setDigestDirty(true); setDigestForm(f => ({ ...f, enabled: e.target.checked })); }}
              className="h-4 w-4 rounded border-line"
            />
            <span>Enable daily digest webhook (08:00 PKT)</span>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Alert window (hours)">
              <input
                type="number"
                min={6}
                max={336}
                value={digestForm.withinHours}
                onChange={e => { setDigestDirty(true); setDigestForm(f => ({ ...f, withinHours: Number(e.target.value) })); }}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Webhook URL (Slack / Teams / Discord / HTTP)">
                <input
                  type="url"
                  placeholder="https://hooks.slack.com/services/..."
                  value={digestForm.webhookUrl}
                  onChange={e => { setDigestDirty(true); setDigestForm(f => ({ ...f, webhookUrl: e.target.value })); }}
                  className={FIELD_INPUT_CLASS}
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              disabled={digestSaving}
              onClick={async () => {
                if (!Number.isFinite(digestForm.withinHours) || digestForm.withinHours < 6 || digestForm.withinHours > 336) {
                  onMessage('Alert window must be between 6 and 336 hours.');
                  return;
                }
                if (digestForm.enabled && !digestForm.webhookUrl.trim()) {
                  onMessage('Enter a webhook URL before enabling daily digest delivery.');
                  return;
                }
                setDigestSaving(true);
                try {
                  await apiMutate('/api/system/digest/settings', 'POST', digestForm);
                  setDigestDirty(false);
                  onMessage('Daily digest settings saved.');
                  void onReload();
                } catch (err: any) {
                  onMessage(err?.message || 'Could not save daily digest settings.');
                } finally {
                  setDigestSaving(false);
                }
              }}
            >
              {digestSaving ? 'Saving…' : 'Save digest settings'}
            </Button>
            <Button
              variant="ghost"
              disabled={digestRefreshing}
              onClick={async () => {
                const reqHours = Number.isFinite(digestForm.withinHours)
                  ? Math.min(336, Math.max(6, Math.round(digestForm.withinHours)))
                  : 48;
                setDigestRefreshing(true);
                try {
                  const data = await apiJson<
                    DigestAlertCounts & {
                      settings?: { enabled?: boolean; webhookUrl?: string; withinHours?: number };
                    }
                  >(`/api/system/digest?hours=${reqHours}`);
                  setDigestSummary({
                    closingSoonCount: data.closingSoonCount ?? 0,
                    unacknowledgedCorrigendaCount: data.unacknowledgedCorrigendaCount ?? 0,
                    newMatchesLast24hCount: data.newMatchesLast24hCount ?? 0
                  });
                  setQueriedWithinHours(reqHours);
                  if (data.settings) {
                    setDigestForm({
                      enabled: Boolean(data.settings.enabled),
                      webhookUrl: data.settings.webhookUrl ?? '',
                      withinHours: data.settings.withinHours ?? 48
                    });
                    setDigestDirty(false);
                  }
                } catch {
                  onMessage('Could not refresh digest status.');
                } finally {
                  setDigestRefreshing(false);
                }
              }}
            >
              <RotateCw aria-hidden="true" className={`h-4 w-4 ${digestRefreshing ? 'motion-safe:animate-spin' : ''}`} />
              {digestRefreshing ? 'Refreshing…' : 'Refresh digest'}
            </Button>
          </div>
        </div>
      </DataSection>

      <DataSection title="Export to Excel" description="Downloads a spreadsheet file you can open in Excel.">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="What to include">
            <select value={scope} onChange={e => setScope(e.target.value)} className="h-10 rounded-lg border border-line bg-surface px-3">
              <option value="all">Everything</option>
              <option value="inbox">Inbox only</option>
              <option value="pipeline">Pipeline only</option>
            </select>
          </Field>
          <Button variant="primary" onClick={() => { window.location.href = `/api/export/csv?scope=${scope}`; }}>
            <Download className="h-4 w-4" /> Export
          </Button>
        </div>
      </DataSection>
    </div>
  );
}
