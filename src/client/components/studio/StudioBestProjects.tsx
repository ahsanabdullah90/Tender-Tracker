import { useEffect, useState } from 'react';
import type { ProjectRankResult } from '../../../shared/firmProjects';
import { Chip } from '../../ui';
import { apiJson } from '../../utils/apiClient';

interface StudioBestProjectsProps {
  tenderId: string;
  /** Changes when the bid team changes, so the list is read again. */
  bidTeamKey: string;
}

const money = (n: number) => `PKR ${(n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 })}M`;

/**
 * The best confirmed projects for this bid's similar-assignment criterion (V1), each with plain reasons.
 * Advisory only: the TECH-2 form uses the same list, and a project that misses the RFP's minimums is marked.
 */
export function StudioBestProjects({ tenderId, bidTeamKey }: StudioBestProjectsProps) {
  const [loaded, setLoaded] = useState<{ key: string; result: ProjectRankResult } | null>(null);
  const key = `|`;

  useEffect(() => {
    let live = true;
    apiJson<ProjectRankResult>(`/api/vault/projects/rank/${encodeURIComponent(tenderId)}`)
      .then(r => {
        if (live && Array.isArray(r?.best)) setLoaded({ key, result: r });
      })
      .catch(() => {
        /* the strip is advisory: stay hidden when the list cannot be read */
      });
    return () => {
      live = false;
    };
  }, [tenderId, bidTeamKey, key]);

  // A result for an earlier tender or team stays hidden until the new one arrives.
  const result = loaded?.key === key ? loaded.result : null;
  if (!result) return null;
  if (result.considered === 0) {
    return (
      <p className="text-xs text-ink-muted" data-testid="best-projects-empty">
        No confirmed projects for this bid team yet. Add them under Sources, Vault, Projects register.
      </p>
    );
  }

  return (
    <section aria-label="Best projects for this bid" className="space-y-1.5" data-testid="best-projects">
      <div className="text-xs font-semibold text-ink">
        Best projects for this bid ({result.best.length} of {result.considered})
      </div>
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {result.best.map(r => (
          <li key={r.project.id} className="space-y-1 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold">{r.project.title}</span>
              {r.project.value_pkr != null && <Chip>{money(r.project.value_pkr)}</Chip>}
              <Chip tone={r.qualifies && r.similar ? 'ok' : 'warn'}>
                {r.qualifies && r.similar
                  ? 'Meets the RFP minimums'
                  : r.similar
                    ? 'Below the RFP minimums'
                    : 'Different subject'}
              </Chip>
            </div>
            <ul className="list-disc pl-4 text-ink-muted">
              {r.reasons.map(reason => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
