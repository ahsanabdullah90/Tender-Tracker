/** Inbox: a gentle notice when the active profile's AI fit checks passed $1 today (P-4a). It never stops anything. */
import { AlertTriangle } from 'lucide-react';
import { useProfileSettings } from '../app/ProfileSettingsContext';

export function FitSpendBanner({ className = 'mb-3' }: { className?: string }) {
  const report = useProfileSettings().spend;
  const mine = report?.profiles.find(p => p.profileId === report.activeProfileId);
  if (!report || !mine?.overWarning) return null;
  return (
    <div
      role="status"
      data-testid="fit-spend-banner"
      className={`${className} flex items-center gap-2 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn`}
    >
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>
        {mine.profileName} has spent ${mine.todayUsd.toFixed(2)} on AI fit checks today, over the ${report.warningUsd}{' '}
        daily warning. Checks keep running; this is only a heads-up.
      </span>
    </div>
  );
}
