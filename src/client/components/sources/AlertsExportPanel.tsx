import { useEffect, useState } from 'react';
import { Download, Mail, RotateCw, Send } from 'lucide-react';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { DataSection, DigestAlertCounts, Field, StorageSummary } from './shared';
import { asErrorLike } from '../../../shared/errors.js';

interface AlertsExportPanelProps {
  /** Reports unsaved digest or email changes, for the Settings section status. */
  onDirtyChange?: (dirty: boolean) => void;
  storage: StorageSummary | null;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
}

interface SmtpFormState {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  clearPassword: boolean;
  from: string;
  to: string;
  hasPassword: boolean;
}

const DEFAULT_SMTP_FORM: SmtpFormState = {
  enabled: false,
  host: '',
  port: 587,
  secure: false,
  user: '',
  pass: '',
  clearPassword: false,
  from: '',
  to: '',
  hasPassword: false
};

/** Settings panel for Daily Digest (Webhook + SMTP Email) notifications and Excel CSV exports. */
export function AlertsExportPanel({ storage, onMessage, onReload, onDirtyChange }: AlertsExportPanelProps) {
  const [scope, setScope] = useState('all');
  const [digestForm, setDigestForm] = useState({
    enabled: false,
    webhookUrl: '',
    withinHours: 48
  });
  const [smtpForm, setSmtpForm] = useState<SmtpFormState>(DEFAULT_SMTP_FORM);
  const [digestSummary, setDigestSummary] = useState<DigestAlertCounts | null>(null);
  const [queriedWithinHours, setQueriedWithinHours] = useState(48);
  const [digestDirty, setDigestDirty] = useState(false);
  const [smtpDirty, setSmtpDirty] = useState(false);
  useEffect(() => {
    onDirtyChange?.(digestDirty || smtpDirty);
  }, [digestDirty, smtpDirty, onDirtyChange]);
  const [digestSaving, setDigestSaving] = useState(false);
  const [digestRefreshing, setDigestRefreshing] = useState(false);
  const [digestTesting, setDigestTesting] = useState(false);
  // Draft is null until the operator edits, so the field follows the server value without an effect.
  const [fxDraft, setFxRate] = useState<string | null>(null);
  const fxRate = fxDraft ?? String(storage?.usd_to_pkr_rate ?? 278);
  const [fxSaving, setFxSaving] = useState(false);
  const [toastDraft, setToastDraft] = useState<{ enabled: boolean; minMatchScore: string } | null>(null);
  const toastForm = toastDraft ?? {
    enabled: storage?.toast_alerts?.enabled ?? true,
    minMatchScore: String(storage?.toast_alerts?.minMatchScore ?? 80)
  };
  const [toastSaving, setToastSaving] = useState(false);

  const applySmtpFromServer = (serverSmtp?: NonNullable<StorageSummary['digest']>['settings']['smtp']) => {
    if (!serverSmtp) return;
    setSmtpForm({
      enabled: Boolean(serverSmtp.enabled),
      host: serverSmtp.host ?? '',
      port: serverSmtp.port ?? 587,
      secure: Boolean(serverSmtp.secure),
      user: serverSmtp.user ?? '',
      pass: '',
      clearPassword: false,
      from: serverSmtp.from ?? '',
      to: serverSmtp.to ?? '',
      hasPassword: Boolean(serverSmtp.hasPassword)
    });
  };

  useEffect(() => {
    if (!storage?.digest) return;
    if (!digestDirty) {
      setDigestForm({
        enabled: Boolean(storage.digest.settings.enabled),
        webhookUrl: storage.digest.settings.webhookUrl ?? '',
        withinHours: storage.digest.settings.withinHours ?? 48
      });
    }
    if (!smtpDirty && storage.digest.settings.smtp) {
      applySmtpFromServer(storage.digest.settings.smtp);
    }
    setDigestSummary(storage.digest.summary);
    setQueriedWithinHours(storage.digest.settings.withinHours ?? 48);
  }, [storage, digestDirty, smtpDirty]);

  return (
    <div className="space-y-4">
      <DataSection
        title="Daily digest and closing alerts"
        description="Track bids closing soon and unacknowledged corrigenda, with optional daily 08:00 PKT webhook and email (SMTP) delivery."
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
              <Chip tone="neutral">{digestSummary.newMatchesLast24hCount} new in 24h</Chip>
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium">
            <input
              type="checkbox"
              checked={digestForm.enabled}
              onChange={e => {
                setDigestDirty(true);
                setDigestForm(f => ({ ...f, enabled: e.target.checked }));
              }}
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
                onChange={e => {
                  setDigestDirty(true);
                  setDigestForm(f => ({ ...f, withinHours: Number(e.target.value) }));
                }}
                className={FIELD_INPUT_CLASS}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Webhook URL (Slack / Teams / Discord / HTTP)">
                <input
                  type="url"
                  placeholder="https://hooks.slack.com/services/..."
                  value={digestForm.webhookUrl}
                  onChange={e => {
                    setDigestDirty(true);
                    setDigestForm(f => ({ ...f, webhookUrl: e.target.value }));
                  }}
                  className={FIELD_INPUT_CLASS}
                />
              </Field>
            </div>
          </div>

          <div className="space-y-3 rounded-lg border border-line bg-surface-2/50 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <Mail className="h-3.5 w-3.5 text-accent" />
                <span>Email digest (SMTP)</span>
                {smtpForm.hasPassword && <Chip tone="ok">Password saved</Chip>}
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={smtpForm.enabled}
                  onChange={e => {
                    setSmtpDirty(true);
                    setSmtpForm(f => ({ ...f, enabled: e.target.checked }));
                  }}
                  className="h-3.5 w-3.5 rounded border-line"
                />
                <span>Enable daily email digest (SMTP, 08:00 PKT)</span>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="sm:col-span-2">
                <Field label="SMTP Host">
                  <input
                    type="text"
                    placeholder="smtp.gmail.com"
                    value={smtpForm.host}
                    onChange={e => {
                      setSmtpDirty(true);
                      setSmtpForm(f => ({ ...f, host: e.target.value }));
                    }}
                    className={FIELD_INPUT_CLASS}
                  />
                </Field>
              </div>
              <Field label="SMTP Port">
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={smtpForm.port}
                  onChange={e => {
                    setSmtpDirty(true);
                    setSmtpForm(f => ({ ...f, port: Number(e.target.value) }));
                  }}
                  className={FIELD_INPUT_CLASS}
                />
              </Field>
              <Field label="SMTP Security">
                <select
                  aria-label="SMTP Security"
                  value={smtpForm.secure ? 'ssl' : 'starttls'}
                  onChange={e => {
                    const useSsl = e.target.value === 'ssl';
                    setSmtpDirty(true);
                    setSmtpForm(f => ({
                      ...f,
                      secure: useSsl,
                      port: useSsl && f.port === 587 ? 465 : !useSsl && f.port === 465 ? 587 : f.port
                    }));
                  }}
                  className={FIELD_INPUT_CLASS}
                >
                  <option value="starttls">STARTTLS (587)</option>
                  <option value="ssl">SSL/TLS (465)</option>
                </select>
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="SMTP Username">
                <input
                  type="text"
                  placeholder="alerts@example.com"
                  value={smtpForm.user}
                  onChange={e => {
                    setSmtpDirty(true);
                    setSmtpForm(f => ({ ...f, user: e.target.value }));
                  }}
                  className={FIELD_INPUT_CLASS}
                />
              </Field>
              <Field
                label="SMTP Password / App Password"
                hint={
                  smtpForm.hasPassword && !smtpForm.clearPassword
                    ? 'Leave blank to keep existing saved password.'
                    : undefined
                }
              >
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      smtpForm.hasPassword && !smtpForm.clearPassword
                        ? '•••••••• (saved)'
                        : 'App password or SMTP secret'
                    }
                    value={smtpForm.pass}
                    onChange={e => {
                      setSmtpDirty(true);
                      setSmtpForm(f => ({ ...f, pass: e.target.value, clearPassword: false }));
                    }}
                    className={FIELD_INPUT_CLASS}
                  />
                  {smtpForm.hasPassword && (
                    <Button
                      size="sm"
                      variant={smtpForm.clearPassword ? 'danger' : 'ghost'}
                      onClick={() => {
                        setSmtpDirty(true);
                        setSmtpForm(f => ({ ...f, pass: '', clearPassword: !f.clearPassword }));
                      }}
                    >
                      {smtpForm.clearPassword ? 'Clearing' : 'Clear'}
                    </Button>
                  )}
                </div>
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="From email">
                <input
                  type="email"
                  placeholder="tenders@yourfirm.com"
                  value={smtpForm.from}
                  onChange={e => {
                    setSmtpDirty(true);
                    setSmtpForm(f => ({ ...f, from: e.target.value }));
                  }}
                  className={FIELD_INPUT_CLASS}
                />
              </Field>
              <Field label="To recipients (comma-separated)">
                <input
                  type="text"
                  placeholder="bidmanager@yourfirm.com, director@yourfirm.com"
                  value={smtpForm.to}
                  onChange={e => {
                    setSmtpDirty(true);
                    setSmtpForm(f => ({ ...f, to: e.target.value }));
                  }}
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
                if (
                  !Number.isFinite(digestForm.withinHours) ||
                  digestForm.withinHours < 6 ||
                  digestForm.withinHours > 336
                ) {
                  onMessage('Alert window must be between 6 and 336 hours.');
                  return;
                }
                if (digestForm.enabled && !digestForm.webhookUrl.trim()) {
                  onMessage('Enter a webhook URL before enabling daily digest delivery.');
                  return;
                }
                if (smtpForm.enabled && (!smtpForm.host.trim() || !smtpForm.to.trim())) {
                  onMessage('Enter an SMTP host and recipient email(s) before enabling email digest delivery.');
                  return;
                }
                const payload: Record<string, unknown> = {
                  enabled: digestForm.enabled,
                  webhookUrl: digestForm.webhookUrl,
                  withinHours: digestForm.withinHours
                };
                if (smtpDirty || smtpForm.enabled) {
                  const smtpPayload: Record<string, unknown> = {
                    enabled: smtpForm.enabled,
                    host: smtpForm.host,
                    port: Number(smtpForm.port) || 587,
                    secure: smtpForm.secure,
                    user: smtpForm.user,
                    from: smtpForm.from,
                    to: smtpForm.to
                  };
                  if (smtpForm.clearPassword) {
                    smtpPayload.clearPassword = true;
                  } else if (smtpForm.pass.trim()) {
                    smtpPayload.pass = smtpForm.pass.trim();
                  }
                  payload.smtp = smtpPayload;
                }

                setDigestSaving(true);
                try {
                  await apiMutate('/api/system/digest/settings', 'POST', payload);
                  setDigestDirty(false);
                  setSmtpDirty(false);
                  setSmtpForm(f => ({ ...f, pass: '', clearPassword: false }));
                  onMessage('Daily digest settings saved.');
                  void onReload();
                } catch (errCaught) {
                  const err = asErrorLike(errCaught);
                  onMessage(err?.message || 'Could not save daily digest settings.');
                } finally {
                  setDigestSaving(false);
                }
              }}
            >
              {digestSaving ? 'Saving…' : 'Save digest settings'}
            </Button>
            <Button
              variant="secondary"
              disabled={digestTesting}
              onClick={async () => {
                setDigestTesting(true);
                try {
                  const res = await apiMutate<{ sentChannels?: string[]; warnings?: string[] }>(
                    '/api/system/digest/test',
                    'POST',
                    { channel: 'all' }
                  );
                  const channels = (res.sentChannels || []).join(' + ') || 'configured channel';
                  const warnSuffix =
                    res.warnings && res.warnings.length > 0 ? ` (warning: ${res.warnings.join('; ')})` : '';
                  onMessage(`Test digest sent via ${channels}${warnSuffix}.`);
                } catch (errCaught) {
                  const err = asErrorLike(errCaught);
                  onMessage(err?.message || 'Could not send test digest.');
                } finally {
                  setDigestTesting(false);
                }
              }}
            >
              <Send aria-hidden="true" className="h-3.5 w-3.5" />
              {digestTesting ? 'Sending test…' : 'Send test digest'}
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
                      settings?: {
                        enabled?: boolean;
                        webhookUrl?: string;
                        withinHours?: number;
                        smtp?: NonNullable<StorageSummary['digest']>['settings']['smtp'];
                      };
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
                    if (data.settings.smtp) {
                      applySmtpFromServer(data.settings.smtp);
                    }
                    setDigestDirty(false);
                    setSmtpDirty(false);
                  }
                } catch {
                  onMessage('Could not refresh digest status.');
                } finally {
                  setDigestRefreshing(false);
                }
              }}
            >
              <RotateCw
                aria-hidden="true"
                className={`h-4 w-4 ${digestRefreshing ? 'motion-safe:animate-spin' : ''}`}
              />
              {digestRefreshing ? 'Refreshing…' : 'Refresh digest'}
            </Button>
          </div>
        </div>
      </DataSection>

      <DataSection
        title="Desktop tray notifications"
        description="The Windows tray icon shows a notification when a scan finds new high-match tenders, a tracked bid closes within 24 hours, or new corrigenda arrive. Each tender is announced once."
      >
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium">
            <input
              type="checkbox"
              checked={toastForm.enabled}
              onChange={e => setToastDraft({ ...toastForm, enabled: e.target.checked })}
              className="h-4 w-4 rounded border-line"
            />
            <span>Show desktop notifications</span>
          </label>
          <Field label="Minimum match score (50–100)">
            <input
              type="number"
              min={50}
              max={100}
              value={toastForm.minMatchScore}
              onChange={e => setToastDraft({ ...toastForm, minMatchScore: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Button
            variant="secondary"
            disabled={toastSaving}
            onClick={async () => {
              const score = Number(toastForm.minMatchScore);
              if (!Number.isInteger(score) || score < 50 || score > 100) {
                onMessage('Minimum match score must be a whole number between 50 and 100.');
                return;
              }
              setToastSaving(true);
              try {
                await apiMutate('/api/system/toast-alerts', 'POST', {
                  enabled: toastForm.enabled,
                  minMatchScore: score
                });
                setToastDraft(null);
                onMessage('Desktop notification settings saved.');
                void onReload();
              } catch (errCaught) {
                onMessage(asErrorLike(errCaught)?.message || 'Could not save desktop notification settings.');
              } finally {
                setToastSaving(false);
              }
            }}
          >
            {toastSaving ? 'Saving…' : 'Save notifications'}
          </Button>
        </div>
      </DataSection>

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
              window.location.href = `/api/export/csv?scope=${scope}`;
            }}
          >
            <Download className="h-4 w-4" /> Export
          </Button>
        </div>
      </DataSection>

      <DataSection
        title="Bid value currency"
        description="Pipeline Analytics converts USD estimates (UNDP, World Bank, ADB) to approximate PKR at this rate."
      >
        <div className="flex flex-wrap items-end gap-3">
          <Field label="USD → PKR rate">
            <input
              type="number"
              min={1}
              max={10000}
              step="0.01"
              value={fxRate}
              onChange={e => setFxRate(e.target.value)}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Button
            variant="secondary"
            disabled={fxSaving}
            onClick={async () => {
              const rate = Number(fxRate);
              if (!Number.isFinite(rate) || rate < 1 || rate > 10000) {
                onMessage('USD → PKR rate must be between 1 and 10000.');
                return;
              }
              setFxSaving(true);
              try {
                await apiMutate('/api/system/fx-rate', 'POST', { usdToPkrRate: rate });
                onMessage(`USD → PKR rate saved (${rate}).`);
                setFxRate(null);
                void onReload();
              } catch (errCaught) {
                onMessage(asErrorLike(errCaught)?.message || 'Could not save the USD → PKR rate.');
              } finally {
                setFxSaving(false);
              }
            }}
          >
            {fxSaving ? 'Saving…' : 'Save rate'}
          </Button>
        </div>
      </DataSection>
    </div>
  );
}
