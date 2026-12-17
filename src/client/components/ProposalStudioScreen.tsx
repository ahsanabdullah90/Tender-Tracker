import React, { useMemo, useState } from 'react';
import { FileText } from 'lucide-react';
import type { Tender } from '../../shared/types';
import { Chip, DeadlineChip, EmptyState, Panel, type LoadState } from '../ui';
import { LoadErrorPanel } from '../ui/panels';
import { useResetOnChange } from '../utils/hooks';
import { ProposalStudioSection } from './inbox/ProposalStudioSection';
import { stageOf } from './pipeline/pipelineModel';
import { useHydratedTender } from './pipeline/useHydratedTender';
import { StudioOpportunityList } from './studio/StudioOpportunityList';
import { studioOpportunities, type StudioStageFilter } from './studio/studioModel';
import { useDraftCounts } from './studio/useDraftCounts';

interface ProposalStudioScreenProps {
  /** The Pipeline's tenders (summary rows); the screen keeps only the tracked stages. */
  tenders: Tender[];
  loadState?: LoadState;
  loadError?: string | null;
  onRetry?: () => void;
  headerActions?: React.ReactNode;
  /** A tender to open straight away (command palette, Today). */
  focusId?: string | null;
  /** True when `tenders` are `fields=summary` rows that need their full detail for the Studio. */
  summaryList?: boolean;
  onTenderUpdated?: (tender: Tender) => void;
}

/** Proposal Studio as its own screen: tracked opportunities on the left, the Studio workflow on the right. */
export function ProposalStudioScreen(props: ProposalStudioScreenProps) {
  const loadState: LoadState = props.loadState ?? 'loaded';
  const [stage, setStage] = useState<StudioStageFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(props.focusId ?? null);
  // A new focus request (command palette, Today) opens that bid.
  useResetOnChange(props.focusId, focusId => {
    if (focusId) setSelectedId(focusId);
  });

  const opportunities = useMemo(() => studioOpportunities(props.tenders, stage), [props.tenders, stage]);
  const total = useMemo(() => studioOpportunities(props.tenders, 'all').length, [props.tenders]);
  const selected = props.tenders.find(t => t.id === selectedId) ?? null;
  const { tender, updateHydrated } = useHydratedTender(selected, Boolean(props.summaryList));
  const { counts, reload } = useDraftCounts(selectedId);

  return (
    <div className="flex flex-1 flex-col gap-4 p-6" data-testid="proposal-studio-screen">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold">Proposal Studio</h1>
        <span className="font-mono text-sm text-ink-muted">{total}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">{props.headerActions}</div>
      </div>

      {loadState === 'error' ? (
        <LoadErrorPanel title="Couldn't load your opportunities" message={props.loadError} onRetry={props.onRetry} />
      ) : (
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
          <Panel>
            <StudioOpportunityList
              opportunities={opportunities}
              selectedId={selectedId}
              draftCounts={counts}
              stage={stage}
              onStageChange={setStage}
              onSelect={setSelectedId}
            />
          </Panel>
          <Panel className="p-4" testId="studio-workspace">
            {tender ? (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <h2 className="text-base font-semibold text-ink">{tender.title}</h2>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Chip>{stageOf(tender.pipeline_status)?.label ?? tender.pipeline_status}</Chip>
                    <DeadlineChip closingDate={tender.closing_date} />
                    {tender.organization && <span className="text-xs text-ink-muted">{tender.organization}</span>}
                  </div>
                </div>
                <ProposalStudioSection
                  key={`studio-${tender.id}`}
                  tender={tender}
                  onTenderUpdated={updated => {
                    updateHydrated(updated);
                    props.onTenderUpdated?.(updated);
                    reload();
                  }}
                />
              </div>
            ) : (
              <EmptyState
                icon={<FileText aria-hidden="true" className="h-8 w-8" />}
                title="Pick an opportunity"
                body="Choose a tracked bid on the left to prepare its bid workspace and draft its documents."
              />
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
