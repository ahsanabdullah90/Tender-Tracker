/** AI Tools: each profile's fit-check spend today, with a warning over $1 a day (P-4a). It never stops a check. */
import { useEffect, useState } from 'react';
import type { FitSpendReport } from '../../../shared/profileSpend';
import { Chip } from '../../ui';
import { apiJson } from '../../utils/apiClient';
import { DataSection } from './shared';

/** Loads the report once; null while loading or when the route is missing. */
export function useFitSpendReport(): FitSpendReport | null {
  const [report, setReport] = useState<FitSpendReport | null>(null);
  useEffect(() => {
    let live = true;
    apiJson<FitSpendReport>('/api/ai/fit-spend')
      .then(data => {
        if (live && data && Array.isArray(data.profiles)) setReport(data);
      })
      .catch(() => {
        /* the warning is optional: without the route nothing is shown */
      });
    return () => {
      live = false;
    };
  }, []);
  return report;
}

export function FitSpendSection() {
  const report = useFitSpendReport();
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
