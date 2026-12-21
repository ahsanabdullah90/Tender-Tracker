import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { StudioPreflightCheckStatus, StudioPreflightSummary } from '../../../shared/types';
import { Chip } from '../../ui';

interface StudioPreflightStripProps {
  preflight: StudioPreflightSummary;
}

const TONE_MAP: Record<StudioPreflightCheckStatus, 'ok' | 'warn' | 'neutral'> = {
  ok: 'ok',
  warn: 'warn',
  info: 'neutral'
};

function StatusIcon({ status }: { status: StudioPreflightCheckStatus }) {
  if (status === 'ok') return <CheckCircle2 aria-hidden="true" className="h-3 w-3 shrink-0" />;
  if (status === 'warn') return <AlertTriangle aria-hidden="true" className="h-3 w-3 shrink-0" />;
  return <Info aria-hidden="true" className="h-3 w-3 shrink-0" />;
}

/**
 * Advisory, non-blocking Proposal Studio pre-flight strip (S-4, G-11).
 * Surfaces Lead Bidder, JV partner(s), verified Vault cards, indexed RFP docs, and statutory registration expiry.
 */
export function StudioPreflightStrip({ preflight }: StudioPreflightStripProps) {
  return (
    <div
      role="region"
      aria-label="Proposal pre-flight checks"
      data-testid="studio-preflight-strip"
      className="flex flex-wrap items-center gap-1.5"
    >
      {preflight.checks.map(check => (
        <Chip key={check.key} tone={TONE_MAP[check.status]} title={check.detail}>
          <StatusIcon status={check.status} />
          <span className="font-semibold">{check.label}:</span>
          <span className="font-normal">{check.detail}</span>
        </Chip>
      ))}
    </div>
  );
}
