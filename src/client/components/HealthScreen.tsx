import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import type { HealthReport } from '../../shared/healthReport';
import { Button, LoadingRegion, Skeleton, errorMessageOf } from '../ui';
import { LoadErrorPanel, Notice } from '../ui/panels';
import { apiJson } from '../utils/apiClient';
import { formatDateTime } from '../utils/format';
import type { Section } from './AppShell';
import { HealthPortalsTable } from './health/HealthPortalsTable';
import { HealthSectionCard } from './health/HealthSectionCard';
import type { SettingsSubTab } from './sources/shared';

interface HealthScreenProps {
  onNavigate: (section: Section, subTab?: SettingsSubTab) => void;
  headerActions?: ReactNode;
}

/** The page keeps itself current while it is open. */
const REFRESH_MS = 60_000;

function overallText(report: HealthReport): { tone: 'danger' | 'warn' | 'ok'; text: string } {
  const red = report.sections.filter(s => s.tone === 'danger').length;
  const amber = report.sections.filter(s => s.tone === 'warn').length;
  if (red) return { tone: 'danger', text: `${red} ${red === 1 ? 'thing needs' : 'things need'} fixing.` };
  if (amber) return { tone: 'warn', text: `Working, with ${amber} ${amber === 1 ? 'thing' : 'things'} to look at.` };
  return { tone: 'ok', text: 'Everything is working.' };
}

/** One page that answers "is the app itself all right?" (UP-2). The rules live in `src/shared/healthReport.ts`. */
export function HealthScreen({ onNavigate, headerActions }: HealthScreenProps) {
  const [report, setReport] = useState<HealthReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const mountedRef = useRef(true);

  const load = useCallback(
    () =>
      apiJson<HealthReport>('/api/health/report')
        .then(data => {
          if (!mountedRef.current) return;
          setReport(data);
          setError(null);
        })
        .catch(err => {
          if (mountedRef.current) setError(errorMessageOf(err, 'Failed to load the health report'));
        }),
    []
  );

  useEffect(() => {
    mountedRef.current = true;
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    if (mountedRef.current) setRefreshing(false);
  };

  const overall = report ? overallText(report) : null;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-ink">Health</h1>
          <p className="mt-1 text-xs text-ink-muted">
            Whether the app itself is working: portals, documents, AI, backups, sync, disk and database.
            {report && ` Updated ${formatDateTime(report.generatedAt)}.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" disabled={refreshing} onClick={() => void refresh()}>
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${refreshing ? 'motion-safe:animate-spin' : ''}`} />
            Refresh
          </Button>
          {headerActions}
        </div>
      </header>

      {report && error && <Notice tone="danger">{error}</Notice>}

      {report && overall ? (
        <>
          <Notice tone={overall.tone} testId="health-overall">
            {overall.text}
          </Notice>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {report.sections.map(section => (
              <HealthSectionCard
                key={section.id}
                section={section}
                aiConnections={report.aiConnections}
                onNavigate={onNavigate}
              />
            ))}
          </div>
          <HealthPortalsTable portals={report.portals} onChanged={load} />
        </>
      ) : error ? (
        <LoadErrorPanel title="Couldn't load the health report" message={error} onRetry={() => void refresh()} />
      ) : (
        <LoadingRegion label="Loading the health report">
          <Skeleton className="h-32 w-full" />
        </LoadingRegion>
      )}
    </div>
  );
}
