import { useEffect, useState } from 'react';
import { CalendarCheck2 } from 'lucide-react';
import type { UpcomingMilestoneItem } from '../../../shared/bidControlTypes';
import { apiJson } from '../../utils/apiClient';
import { formatDate, pipelineStatusLabel } from '../../utils/format';
import { Chip, Panel } from '../../ui';

interface UpcomingMilestonesCardProps {
  onOpenTender: (tenderId: string) => void;
}

export function UpcomingMilestonesCard({ onOpenTender }: UpcomingMilestonesCardProps) {
  const [milestones, setMilestones] = useState<UpcomingMilestoneItem[]>([]);

  useEffect(() => {
    let active = true;
    apiJson<{ milestones: UpcomingMilestoneItem[] }>('/api/tenders/milestones/upcoming?days=14')
      .then(res => {
        if (active && Array.isArray(res?.milestones)) setMilestones(res.milestones);
      })
      .catch(() => {
        /* best-effort load; ignore when offline or unmocked */
      });
    return () => {
      active = false;
    };
  }, []);

  if (milestones.length === 0) return null;

  return (
    <Panel testId="today-milestones" className="flex min-w-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-bold">
          <CalendarCheck2 className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          <span className="truncate">Upcoming bid milestones</span>
          <span className="font-mono text-xs font-semibold text-ink-muted">{milestones.length}</span>
        </h2>
      </div>
      <ul>
        {milestones.slice(0, 6).map(item => (
          <li key={item.milestone.id}>
            <button
              type="button"
              onClick={() => onOpenTender(item.milestone.tender_id)}
              className="flex w-full cursor-pointer items-center justify-between gap-3 border-b border-line px-4 py-2.5 text-left last:border-b-0 hover:bg-surface-2"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{item.milestone.title}</span>
                <span className="block truncate text-xs text-ink-muted">
                  {item.tender_title} · {pipelineStatusLabel(item.pipeline_status)}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {item.milestone.source === 'corrigendum' && <Chip tone="warn">Revised</Chip>}
                <Chip>{formatDate(item.milestone.due_at)}</Chip>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
