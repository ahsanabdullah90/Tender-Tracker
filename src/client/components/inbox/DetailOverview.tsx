import React, { useState } from 'react';
import { ExternalLink, Sparkles } from 'lucide-react';
import { Tender } from '../../../shared/types';
import { isInboxTenderStatus } from '../../../shared/tenderStatus';
import { isSafeHttpUrl } from '../../../shared/documentUtils';
import { Chip } from '../../ui';
import { asList, formatDate, isSemanticKeyword, keywordText } from '../../utils/format';
import type { TenderDocProcessingState } from './detailHelpers';
import { explainPriorityRanking, type PriorityModelStatus } from './priority';
import type { AiStatusMessage } from './tenderActions';
import { DetailSummarySection } from './DetailSummarySection';
import { DossierSection, type DossierFileEntry } from './DossierSection';
import { AgencyHistoryCard } from './AgencyHistoryCard';
import { BidChecklistSection } from './BidChecklistSection';
import { BidMilestonesSection } from './BidMilestonesSection';
import { FitSummary } from './FitInfo';
import { EligibilitySection } from './EligibilityInfo';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

export type NoteSaveState = 'idle' | 'saving' | 'saved' | 'failed';

function Fact({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-lg bg-surface-2 px-3 py-2.5">
      <div className="text-xs text-ink-muted">{label}</div>
      <div className={`mt-0.5 text-sm font-semibold ${mono ? 'font-mono' : ''}`}>{value}</div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className={`mb-2 ${SECTION_LABEL_CLASS}`}>{children}</h3>;
}

interface DetailOverviewProps {
  tender: Tender;
  docState: TenderDocProcessingState;
  priorityModel?: PriorityModelStatus | null;
  now?: number;
  analyzing: boolean;
  fetchingDocs: boolean;
  uploadingFile: boolean;
  notes: string;
  noteState: NoteSaveState;
  onAnalyzeWithAi: () => void;
  onTenderSaved: (tender: Tender) => void;
  onStatusMessage: (message: AiStatusMessage) => void;
  onUploadFile: (file: File) => void | Promise<void>;
  onNotesChange: (notes: string) => void;
  onNotesBlur: () => void;
  onOpenTender?: (tenderId: string) => void;
}

/** Overview tab of the Detail pane: facts, match reasons, summary, sources, agency history, documents and notes. */
export function DetailOverview({
  tender: currentTender,
  docState,
  priorityModel,
  now,
  analyzing,
  fetchingDocs,
  uploadingFile,
  notes,
  noteState,
  onAnalyzeWithAi,
  onTenderSaved,
  onStatusMessage,
  onUploadFile,
  onNotesChange,
  onNotesBlur,
  onOpenTender
}: DetailOverviewProps) {
  const [fallbackNow] = useState(() => Date.now());
  const clockNow = now ?? fallbackNow;
  const keywords = asList<string>(currentTender.matched_keywords);
  const files = asList<DossierFileEntry>(currentTender.cached_dossiers);
  const otherSources = asList<{ portalName: string; directUrl: string }>(currentTender.secondary_sources);
  const ranking = isInboxTenderStatus(currentTender.pipeline_status)
    ? explainPriorityRanking(currentTender, clockNow, priorityModel)
    : null;

  return (
    /*
      Wide detail panes (container ≥ 62.5rem, e.g. the Inbox at ≥1920px) split into a reading column
      (max 56rem, about 900px at Default) and a side column (max 32rem) with Documents and Notes. Sizes are in rem so they follow
      the Display size; on 4K the pair stays readable instead of stretching across the pane. Narrower panes stack every section in
      the original order: the two groups use `display: contents` and the sections carry `order`.
    */
    <div
      data-testid="detail-overview"
      className="flex flex-col gap-6 @min-[62.5rem]:grid @min-[62.5rem]:grid-cols-[minmax(0,56rem)_minmax(17.5rem,32rem)] @min-[62.5rem]:items-start"
    >
      <div className="contents @min-[62.5rem]:flex @min-[62.5rem]:min-w-0 @min-[62.5rem]:flex-col @min-[62.5rem]:gap-6">
        {/* Fact Strip */}
        <div className="order-1 grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Fact label="Estimated value" value={currentTender.estimated_value || 'Not disclosed'} mono />
          <Fact label="Published" value={formatDate(currentTender.publish_date, 'Not stated')} mono />
          <Fact label="Match" value={`${currentTender.match_score || 0}%`} mono />
        </div>

        <FitSummary tender={currentTender} />

        {ranking && (
          <div className="order-2" data-testid="priority-explanation">
            <SectionTitle>Why ranked here</SectionTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip tone="accent" className="font-mono">
                Priority {ranking.score}
              </Chip>
              {ranking.learned && <Chip tone="ok">Learned</Chip>}
              {ranking.factors.map(f => (
                <Chip key={f.label} tone={f.direction === 'up' ? 'ok' : f.direction === 'down' ? 'warn' : 'neutral'}>
                  {f.label}
                </Chip>
              ))}
            </div>
          </div>
        )}

        <EligibilitySection tender={currentTender} onTenderSaved={onTenderSaved} />

        <div className="order-2">
          <SectionTitle>Why it matched</SectionTitle>
          <div className="flex flex-wrap gap-1.5">
            {asList<string>(currentTender.domain_tracks).map(t => (
              <Chip key={t} tone="accent">
                {t}
              </Chip>
            ))}
            {keywords.map(k =>
              isSemanticKeyword(k) ? (
                <Chip key={k} title="Matched by meaning (semantic match)">
                  <Sparkles aria-hidden="true" className="h-3 w-3 text-accent" />
                  {keywordText(k)}
                  <span className="sr-only"> (semantic match)</span>
                </Chip>
              ) : (
                <Chip key={k}>{keywordText(k)}</Chip>
              )
            )}
          </div>
        </div>

        {/* Scope / Summary Section with Keyword Highlighting */}
        <div className="order-3 min-w-0">
          <DetailSummarySection
            key={currentTender.id}
            tender={currentTender}
            keywords={keywords}
            docState={docState}
            analyzing={analyzing}
            onAnalyzeWithAi={onAnalyzeWithAi}
            onTenderSaved={onTenderSaved}
            onStatusMessage={onStatusMessage}
          />
        </div>

        {otherSources.length > 0 && (
          <div className="order-5">
            <SectionTitle>Also listed on</SectionTitle>
            <div className="space-y-1.5">
              {otherSources.map((s, i) =>
                isSafeHttpUrl(s.directUrl) ? (
                  <a
                    key={i}
                    href={s.directUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between rounded-lg bg-surface-2 px-3 py-2 hover:underline"
                  >
                    <span className="font-medium">{s.portalName}</span>
                    <ExternalLink className="h-4 w-4 text-ink-muted" />
                  </a>
                ) : (
                  <div
                    key={i}
                    className="flex items-center justify-between rounded-lg bg-surface-2 px-3 py-2 text-ink-muted"
                  >
                    <span className="font-medium">{s.portalName}</span>
                  </div>
                )
              )}
            </div>
          </div>
        )}

        <div className="order-5 min-w-0">
          <AgencyHistoryCard
            tenderId={currentTender.id}
            organization={currentTender.organization}
            onOpenTender={onOpenTender}
          />
        </div>
        {!isInboxTenderStatus(currentTender.pipeline_status) && (
          <div className="order-5 flex min-w-0 flex-col gap-4">
            <BidChecklistSection key={`cl-${currentTender.id}`} tenderId={currentTender.id} />
            <BidMilestonesSection key={`ms-${currentTender.id}`} tenderId={currentTender.id} />
          </div>
        )}
      </div>

      <div
        data-testid="detail-side-column"
        className="contents @min-[62.5rem]:flex @min-[62.5rem]:min-w-0 @min-[62.5rem]:flex-col @min-[62.5rem]:gap-6"
      >
        {/* Documents / Dossiers Section */}
        <div className="order-4 min-w-0">
          <DossierSection
            key={currentTender.id}
            tenderId={currentTender.id}
            files={files}
            docState={docState}
            fetchingDocs={fetchingDocs}
            uploadingFile={uploadingFile}
            onUploadFile={onUploadFile}
          />
        </div>

        <div className="order-6">
          <div className="mb-2 flex items-center justify-between">
            <h3 className={`${SECTION_LABEL_CLASS}`}>Notes</h3>
            <span className={`text-xs ${noteState === 'failed' ? 'text-danger' : 'text-ink-muted'}`}>
              {noteState === 'saving'
                ? 'Saving…'
                : noteState === 'saved'
                  ? 'Saved'
                  : noteState === 'failed'
                    ? 'Could not save'
                    : 'Auto-saves as you type'}
            </span>
          </div>
          <textarea
            value={notes}
            onChange={e => onNotesChange(e.target.value)}
            onBlur={onNotesBlur}
            rows={4}
            placeholder="Bank guarantee, partner contacts, site visit dates…"
            className="w-full rounded-lg border border-line bg-surface p-3 text-sm placeholder:text-ink-muted"
          />
        </div>
      </div>
    </div>
  );
}
