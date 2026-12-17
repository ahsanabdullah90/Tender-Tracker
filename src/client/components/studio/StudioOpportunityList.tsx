import type { Tender } from '../../../shared/types';
import { Chip, DeadlineChip, FIELD_INPUT_CLASS } from '../../ui';
import { stageOf } from '../pipeline/pipelineModel';
import { draftCountLabel, STUDIO_STAGE_OPTIONS, type StudioStageFilter } from './studioModel';

interface StudioOpportunityListProps {
  opportunities: Tender[];
  selectedId: string | null;
  draftCounts: Record<string, number>;
  stage: StudioStageFilter;
  onStageChange: (stage: StudioStageFilter) => void;
  onSelect: (tenderId: string) => void;
}

/** The Studio's left pane: tracked opportunities with a stage filter, deadline and draft count. */
export function StudioOpportunityList(props: StudioOpportunityListProps) {
  const { opportunities, selectedId, draftCounts, stage } = props;
  return (
    <div className="flex min-h-0 flex-col" data-testid="studio-opportunity-list">
      <div className="border-b border-line p-3">
        <label className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
          Stage
          <select
            value={stage}
            onChange={e => props.onStageChange(e.target.value as StudioStageFilter)}
            className={`${FIELD_INPUT_CLASS} flex-1 text-sm font-normal text-ink`}
          >
            {STUDIO_STAGE_OPTIONS.map(option => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {opportunities.length === 0 ? (
        <p className="p-4 text-sm text-ink-muted" data-testid="studio-list-empty">
          {stage === 'all'
            ? 'No tracked opportunities yet. Choose Track this bid on a tender in the Inbox.'
            : 'No opportunities in this stage.'}
        </p>
      ) : (
        <ul className="divide-y divide-line overflow-y-auto" aria-label="Tracked opportunities">
          {opportunities.map(tender => {
            const drafts = draftCounts[tender.id] ?? 0;
            const selected = tender.id === selectedId;
            return (
              <li key={tender.id}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => props.onSelect(tender.id)}
                  className={`flex w-full flex-col items-start gap-1.5 px-3 py-2.5 text-left hover:bg-surface-2 ${
                    selected ? 'bg-accent-soft' : ''
                  }`}
                >
                  <span className="line-clamp-2 text-sm font-semibold text-ink">{tender.title}</span>
                  {tender.organization && <span className="text-xs text-ink-muted">{tender.organization}</span>}
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Chip>{stageOf(tender.pipeline_status)?.label ?? tender.pipeline_status}</Chip>
                    <DeadlineChip closingDate={tender.closing_date} />
                    <Chip tone={drafts > 0 ? 'accent' : 'neutral'}>{draftCountLabel(drafts)}</Chip>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
