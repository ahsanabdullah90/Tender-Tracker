import { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import {
  formatExpiryCountdown,
  type RegistrationExpiryWarning,
  type RegistrationExpiryWarningsSummary
} from '../../../shared/vaultExpiry';
import { apiJson } from '../../utils/apiClient';
import { Button, Chip, Panel } from '../../ui';

const LIST_LIMIT = 6;

const ROLE_LABELS: Record<string, string> = {
  own_sister: 'Sister',
  jv_partner: 'JV'
};

interface VaultExpiryWarningsCardProps {
  onOpenVault: () => void;
  refreshKey?: string | number;
}

/** Today card showing expired or soon-to-expire company registrations; hidden when there are none. */
export function VaultExpiryWarningsCard({ onOpenVault, refreshKey = '' }: VaultExpiryWarningsCardProps) {
  const [summary, setSummary] = useState<RegistrationExpiryWarningsSummary | null>(null);

  useEffect(() => {
    let active = true;
    apiJson<RegistrationExpiryWarningsSummary>('/api/vault/expiry-warnings')
      .then(res => {
        if (!active || !Array.isArray(res?.warnings)) return;
        setSummary(res);
      })
      .catch(() => {
        /* best-effort load; ignore when offline or unmocked */
      });
    return () => {
      active = false;
    };
  }, [refreshKey]);

  const warnings: RegistrationExpiryWarning[] = summary?.warnings ?? [];
  if (warnings.length === 0) return null;

  const expiredCount = summary?.expiredCount ?? 0;
  const expiringSoonCount = summary?.expiringSoonCount ?? 0;
  const summaryParts: string[] = [];
  if (expiredCount > 0) summaryParts.push(`${expiredCount} expired`);
  if (expiringSoonCount > 0) summaryParts.push(`${expiringSoonCount} expiring soon`);

  return (
    <Panel testId="today-vault-expiry" className="flex min-w-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-bold">
          <CalendarClock
            className={`h-4 w-4 shrink-0 ${expiredCount > 0 ? 'text-danger' : 'text-warn'}`}
            aria-hidden="true"
          />
          <span className="truncate">Registration renewals</span>
          <span className="font-mono text-xs font-semibold text-ink-muted">{warnings.length}</span>
        </h2>
        <Button variant="link" size="inline" onClick={onOpenVault} className="shrink-0 text-xs">
          Open Firm Vault →
        </Button>
      </div>
      {summaryParts.length > 0 && (
        <p className="border-b border-line bg-surface-2 px-4 py-1.5 text-caption text-ink-muted">
          {summaryParts.join(' · ')} (next 60 days)
        </p>
      )}
      <ul>
        {warnings.slice(0, LIST_LIMIT).map(w => (
          <li
            key={`${w.companyId}:${w.registrationId}`}
            className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 last:border-b-0"
          >
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">
                {w.authorityLabel}
                {w.regNo ? <span className="font-normal text-ink-muted"> ({w.regNo})</span> : null}
              </span>
              <span className="block truncate text-body-sm text-ink-muted">
                {w.companyShortName}
                {ROLE_LABELS[w.companyRole] ? ` · ${ROLE_LABELS[w.companyRole]}` : ''}
              </span>
            </span>
            <Chip tone={w.severity === 'expired' ? 'danger' : 'warn'}>{formatExpiryCountdown(w.daysLeft)}</Chip>
          </li>
        ))}
      </ul>
      {warnings.length > LIST_LIMIT && (
        <button
          type="button"
          onClick={onOpenVault}
          className="w-full cursor-pointer border-t border-line px-4 py-2 text-left text-xs font-semibold text-accent hover:bg-accent-soft"
        >
          +{warnings.length - LIST_LIMIT} more · open Firm Vault
        </button>
      )}
    </Panel>
  );
}
