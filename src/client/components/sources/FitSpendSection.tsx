/** AI Tools: each profile's fit-check spend today, with a warning over $1 a day (P-4a). It never stops a check. */
import { Chip } from '../../ui';
import { useProfileSettings } from '../app/ProfileSettingsContext';
import { DataSection } from './shared';

export function FitSpendSection() {
  const report = useProfileSettings().spend;
  if (!report || report.profiles.length === 0) return null;
  return (
    <DataSection
      title="Fit-check spend per profile"
      description={`The AI fit check runs once for each profile that matched a listing. You are warned when a profile passes $${report.warningUsd} in a day; nothing is ever stopped.`}
    >
      <ul data-testid="fit-spend-section" className="space-y-2">
        {report.profiles.map(p => (
          <li key={p.profileId} className="flex items-center gap-2 text-sm text-ink">
            <span className="min-w-40 font-medium">{p.profileName}</span>
            <span className="font-mono">${p.todayUsd.toFixed(4)} today</span>
            {p.overWarning && <Chip tone="warn">Over ${report.warningUsd} today</Chip>}
          </li>
        ))}
      </ul>
    </DataSection>
  );
}
