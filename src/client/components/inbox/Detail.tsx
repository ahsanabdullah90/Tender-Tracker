import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, Sparkles, TriangleAlert } from 'lucide-react';
import { Tender, CorrigendumLog, DocumentQueueStatus } from '../../../shared/types';
import { isSafeHttpUrl } from '../../../shared/documentUtils';
import { Button, Chip, Tabs } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { useLatestRef } from '../../utils/hooks';
import { asList, fileToBase64, humanizeCode, isSemanticKeyword, keywordText } from '../../utils/format';
import { DeleteTenderModal } from './DeleteTenderModal';
import {
  deadlineProvenance,
  getTenderDocProcessingState,
  hasAutoFetchableDocuments,
  humanReviewReason,
  useTick
} from './detailHelpers';
import { DetailHeader } from './DetailHeader';
import { DetailSummarySection } from './DetailSummarySection';
import { DossierSection } from './DossierSection';
import { ComplianceGapSection } from './ComplianceGapSection';
import { ProposalStudioSection } from './ProposalStudioSection';
import { AgencyHistoryCard } from './AgencyHistoryCard';

export { asList };
export { useTick, deadlineProvenance, humanReviewReason, getTenderDocProcessingState };

function Fact({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-lg bg-surface-2 px-3 py-2.5">
      <div className="text-xs text-ink-muted">{label}</div>
      <div className={`mt-0.5 text-sm font-semibold ${mono ? 'font-mono' : ''}`}>{value}</div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-muted">{children}</h3>;
}

interface DetailProps {
  tender: Tender;
  corrigenda: CorrigendumLog[];
  docQueue?: DocumentQueueStatus;
  onTrack?: () => void;
  onPass?: () => void;
  onWatch?: () => void;
  stageActions?: React.ReactNode;
  onSetResultDate?: (date: string | null) => void;
  onAcknowledgeCorrigendum: (logId: string) => Promise<void>;
  onSaveNotes: (tenderId: string, notes: string) => Promise<void>;
  onToggleBookmark: () => void;
  onOpenVault?: () => void;
  onTenderUpdated?: (tender: Tender) => void;
  onTenderDeleted?: (tenderId: string) => void;
  /** Opens another tender (Agency History links); omitted → prior tenders render as plain text. */
  onOpenTender?: (tenderId: string) => void;
}

/** Detail Pane exported for both Inbox and Pipeline */
export function Detail({
  tender,
  corrigenda,
  docQueue,
  onTrack,
  onPass,
  onWatch,
  stageActions,
  onSetResultDate,
  onAcknowledgeCorrigendum,
  onSaveNotes,
  onToggleBookmark,
  onOpenVault,
  onTenderUpdated,
  onTenderDeleted,
  onOpenTender
}: DetailProps) {
  const [currentTender, setCurrentTender] = useState<Tender>(tender);
  const [notes, setNotes] = useState(tender.status_notes || '');
  const notesRef = useLatestRef(notes);
  const [noteState, setNoteState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const lastSavedNotesRef = useRef(tender.status_notes || '');
  const hasPendingNotesRef = useRef(false);
  const prevTenderIdRef = useRef<string>(tender.id);
  const autoFetchedIdsRef = useRef<Set<string>>(new Set());
  const onSaveNotesRef = useLatestRef(onSaveNotes);
  const onTenderDeletedRef = useLatestRef(onTenderDeleted);
  const onTenderUpdatedRef = useLatestRef(onTenderUpdated);
  const tenderRef = useLatestRef(tender);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchingDocs, setFetchingDocs] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [aiStatusMessage, setAiStatusMessage] = useState<{ text: string; isError?: boolean } | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<'overview' | 'gaps' | 'studio'>('overview');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [retryingDocs, setRetryingDocs] = useState(false);

  useEffect(() => {
    // Stays an effect: switching tenders must first persist the previous tender's unsaved notes.
    // oxlint-disable-next-line react/set-state-in-effect -- prop sync coupled to a save side effect
    setCurrentTender(tender);
    if (prevTenderIdRef.current !== tender.id) {
      if (hasPendingNotesRef.current && notesRef.current !== lastSavedNotesRef.current) {
        hasPendingNotesRef.current = false;
        void Promise.resolve(onSaveNotesRef.current(prevTenderIdRef.current, notesRef.current)).catch(() => {});
      }
      prevTenderIdRef.current = tender.id;
      hasPendingNotesRef.current = false;
      setNotes(tender.status_notes || '');
      lastSavedNotesRef.current = tender.status_notes || '';
      setNoteState('idle');
      setAiStatusMessage(null);
      setCopiedSummary(false);
      setDetailTab('overview');
    } else if (notesRef.current === lastSavedNotesRef.current) {
      // Same tender refreshed via SSE: preserve unsaved operator notes while keeping clean sync
      setNotes(tender.status_notes || '');
      lastSavedNotesRef.current = tender.status_notes || '';
    }
  }, [tender, notesRef, onSaveNotesRef]);

  /** On unmount: stop the copy-feedback timer and flush unsaved notes, reading the values current then. */
  const flushOnUnmount = useCallback(() => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    if (hasPendingNotesRef.current && notesRef.current !== lastSavedNotesRef.current) {
      hasPendingNotesRef.current = false;
      void Promise.resolve(onSaveNotesRef.current(prevTenderIdRef.current, notesRef.current)).catch(() => {});
    }
  }, [notesRef, onSaveNotesRef]);
  useEffect(() => flushOnUnmount, [flushOnUnmount]);

  // Keyed on the tender id only: a refresh of the same tender must not re-trigger the fetch.
  const tenderId = tender.id;
  useEffect(() => {
    const autoFetchedIds = autoFetchedIdsRef.current;
    if (!hasAutoFetchableDocuments(tenderRef.current) || autoFetchedIds.has(tenderId)) {
      return;
    }
    let completed = false;
    autoFetchedIds.add(tenderId);
    const controller = new AbortController();
    const targetTenderId = tenderId;
    setFetchingDocs(true);

    void apiMutate<{ expired?: boolean; message?: string; tender?: Tender }>(
      `/api/tenders/${targetTenderId}/fetch-documents`,
      'POST',
      { forceRefresh: false },
      { signal: controller.signal }
    )
      .then(data => {
        if (controller.signal.aborted) return;
        completed = true;
        if (data.expired) {
          if (prevTenderIdRef.current === targetTenderId) {
            setAiStatusMessage({ text: data.message || 'Deadline has passed: tender removed from the Inbox.' });
          }
          onTenderDeletedRef.current?.(targetTenderId);
        } else if (data.tender) {
          if (prevTenderIdRef.current === targetTenderId) {
            setCurrentTender(data.tender);
          }
          onTenderUpdatedRef.current?.(data.tender);
        }
      })
      .catch(() => {
        autoFetchedIds.delete(targetTenderId);
      })
      .finally(() => {
        if (!controller.signal.aborted && prevTenderIdRef.current === targetTenderId) {
          setFetchingDocs(false);
        }
      });

    return () => {
      controller.abort();
      if (!completed) {
        autoFetchedIds.delete(targetTenderId);
      }
      setFetchingDocs(false);
    };
  }, [tenderId, tenderRef, onTenderDeletedRef, onTenderUpdatedRef]);

  const keywords = asList<string>(currentTender.matched_keywords);
  const files = asList<{ label?: string; localPath: string; mimeType?: string; docType?: string; sizeBytes?: number }>(
    currentTender.cached_dossiers
  );
  const otherSources = asList<{ portalName: string; directUrl: string }>(currentTender.secondary_sources);
  const amendments = corrigenda.filter(c => c.tender_id === currentTender.id);

  const saveNotes = async (notesToSave: string = notes) => {
    const targetId = currentTender.id;
    hasPendingNotesRef.current = false;
    if (notesToSave === lastSavedNotesRef.current) return;
    setNoteState('saving');
    try {
      await onSaveNotesRef.current(targetId, notesToSave);
      if (prevTenderIdRef.current === targetId) {
        lastSavedNotesRef.current = notesToSave;
        setNoteState('saved');
      }
    } catch {
      if (prevTenderIdRef.current === targetId) {
        hasPendingNotesRef.current = true;
        setNoteState('failed');
      }
    }
  };

  useEffect(() => {
    if (notes === lastSavedNotesRef.current) return;
    const targetId = currentTender.id;
    const pendingValue = notes;
    const timer = setTimeout(() => {
      hasPendingNotesRef.current = false;
      void (async () => {
        if (pendingValue === lastSavedNotesRef.current) return;
        setNoteState('saving');
        try {
          await onSaveNotesRef.current(targetId, pendingValue);
          if (prevTenderIdRef.current === targetId) {
            lastSavedNotesRef.current = pendingValue;
            setNoteState('saved');
          }
        } catch {
          if (prevTenderIdRef.current === targetId) {
            hasPendingNotesRef.current = true;
            setNoteState('failed');
          }
        }
      })();
    }, 700);
    return () => clearTimeout(timer);
  }, [notes, currentTender.id, onSaveNotesRef]);

  const handleTrackClick = () => {
    if (notes !== lastSavedNotesRef.current) {
      void saveNotes(notes);
    }
    onTrack?.();
  };

  const handlePassClick = () => {
    if (notes !== lastSavedNotesRef.current) {
      void saveNotes(notes);
    }
    onPass?.();
  };

  const handleCopySummary = async () => {
    const formattedCloses =
      currentTender.closing_date &&
      currentTender.closing_date_formatted &&
      currentTender.closing_date_formatted !== 'Not Available'
        ? currentTender.closing_date_formatted
        : 'No deadline stated';
    const summaryLines = [
      `📋 ${currentTender.title}`,
      `🏛 Organization: ${currentTender.organization}`,
      `🔖 Ref No: ${currentTender.reference_no || 'N/A'}`,
      `⏰ Closes: ${formattedCloses}`,
      currentTender.estimated_value ? `💰 Estimated Value: ${currentTender.estimated_value}` : null,
      `🌐 Portal: ${currentTender.portal_name}`,
      currentTender.direct_url && currentTender.direct_url !== '#' ? `🔗 Link: ${currentTender.direct_url}` : null
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard?.writeText(summaryLines);
      setCopiedSummary(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedSummary(false);
      }, 2000);
    } catch {
      /* clipboard can be unavailable (permissions or insecure context) */
    }
  };

  type TenderMutationPayload = {
    expired?: boolean;
    tender?: Tender;
    message?: string;
    newlyFetched?: number;
    aiExtracted?: boolean;
    error?: string;
  };

  const readMutationError = (err: unknown, apiFallback: string, networkFallback = apiFallback): string => {
    const data = (err as { data?: { error?: string; message?: string } } | null)?.data;
    if (data !== undefined) {
      return data?.error || data?.message || apiFallback;
    }
    return networkFallback;
  };

  const runTenderPostAction = async (
    endpoint: string,
    setBusy: (busy: boolean) => void,
    successText: (data: TenderMutationPayload) => string,
    apiFallback: string,
    networkFallback = apiFallback
  ) => {
    const targetId = currentTender.id;
    setBusy(true);
    setAiStatusMessage(null);
    try {
      const data = await apiMutate<TenderMutationPayload>(`/api/tenders/${targetId}/${endpoint}`, 'POST');
      if (data.expired) {
        if (prevTenderIdRef.current === targetId) {
          setAiStatusMessage({ text: data.message || 'Deadline has passed: tender removed from the Inbox.' });
        }
        onTenderDeletedRef.current?.(targetId);
      } else if (data.tender) {
        if (prevTenderIdRef.current === targetId) {
          setCurrentTender(data.tender);
          setAiStatusMessage({ text: successText(data) });
        }
        onTenderUpdatedRef.current?.(data.tender);
      } else if (prevTenderIdRef.current === targetId) {
        setAiStatusMessage({ text: data.error || apiFallback, isError: true });
      }
    } catch (err) {
      if (prevTenderIdRef.current === targetId) {
        setAiStatusMessage({ text: readMutationError(err, apiFallback, networkFallback), isError: true });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleFetchDocuments = () =>
    runTenderPostAction(
      'fetch-documents',
      setFetchingDocs,
      data => data.message || `Fetched ${data.newlyFetched} document(s) from portal.`,
      'Failed to fetch documents from portal.',
      'Error connecting to document fetch service.'
    );

  const handleAnalyzeWithAi = () =>
    runTenderPostAction(
      'analyze',
      setAnalyzing,
      data => data.message || 'Tender summary extracted with AI.',
      'Could not analyze tender with AI.',
      'Failed to reach AI extraction service.'
    );

  const handleRefreshTender = () =>
    runTenderPostAction(
      'refresh',
      setRefreshing,
      data => data.message || 'Tender information refreshed from portal.',
      'Could not refresh tender from portal.',
      'Failed to refresh tender from portal.'
    );

  const handleFileUpload = async (file: File) => {
    const targetId = currentTender.id;
    setUploadingFile(true);
    setAiStatusMessage(null);
    try {
      const dataBase64 = await fileToBase64(file);
      const data = await apiMutate<TenderMutationPayload>(`/api/tenders/${targetId}/attachments`, 'POST', {
        filename: file.name,
        mimeType: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
        dataBase64,
        label: file.name,
        runAi: true
      });
      if (data.tender) {
        if (prevTenderIdRef.current === targetId) {
          setCurrentTender(data.tender);
          setAiStatusMessage({
            text: data.aiExtracted
              ? 'Tender file saved and summarized with Google AI.'
              : 'Tender file saved to dossier.'
          });
        }
        onTenderUpdatedRef.current?.(data.tender);
      } else if (prevTenderIdRef.current === targetId) {
        setAiStatusMessage({ text: data.error || 'Failed to upload file.', isError: true });
      }
    } catch (err) {
      if (prevTenderIdRef.current === targetId) {
        setAiStatusMessage({ text: readMutationError(err, 'Failed to upload file.'), isError: true });
      }
    } finally {
      setUploadingFile(false);
    }
  };

  const handleConfirmReview = async () => {
    const targetId = currentTender.id;
    setReviewBusy(true);
    try {
      const data = await apiMutate<TenderMutationPayload>(`/api/tenders/${targetId}/review`, 'PATCH', {
        action: 'confirm'
      });
      if (data.tender) {
        if (prevTenderIdRef.current === targetId) {
          setCurrentTender(data.tender);
          setAiStatusMessage({ text: 'Review confirmed.' });
        }
        onTenderUpdatedRef.current?.(data.tender);
      } else if (prevTenderIdRef.current === targetId) {
        setAiStatusMessage({ text: data.error || 'Could not confirm review.', isError: true });
      }
    } catch (err) {
      if (prevTenderIdRef.current === targetId) {
        setAiStatusMessage({ text: readMutationError(err, 'Could not confirm review.'), isError: true });
      }
    } finally {
      setReviewBusy(false);
    }
  };

  const handleRetryDocuments = async () => {
    const targetId = currentTender.id;
    setRetryingDocs(true);
    try {
      const data = await apiMutate<TenderMutationPayload>(`/api/tenders/${targetId}/retry-documents`, 'POST');
      if (data.tender) {
        if (prevTenderIdRef.current === targetId) {
          setCurrentTender(data.tender);
          setAiStatusMessage({ text: data.message || 'Retrying document download.' });
        }
        onTenderUpdatedRef.current?.(data.tender);
      } else if (prevTenderIdRef.current === targetId) {
        setAiStatusMessage({ text: data.error || 'Could not retry documents.', isError: true });
      }
    } catch (err) {
      if (prevTenderIdRef.current === targetId) {
        setAiStatusMessage({ text: readMutationError(err, 'Could not retry documents.'), isError: true });
      }
    } finally {
      setRetryingDocs(false);
    }
  };

  const provenance = deadlineProvenance(currentTender);
  const docState = getTenderDocProcessingState(currentTender, docQueue, fetchingDocs);

  const confirmDeleteTender = async (tenderId: string) => {
    try {
      await apiMutate(`/api/tenders/${tenderId}`, 'DELETE');
    } catch (err) {
      throw new Error(readMutationError(err, 'Failed to delete tender'), { cause: err });
    }
    onTenderDeleted?.(tenderId);
  };

  return (
    <div className="flex h-full flex-col">
      <DetailHeader
        tender={currentTender}
        provenance={provenance}
        docState={docState}
        reviewBusy={reviewBusy}
        fetchingDocs={fetchingDocs}
        retryingDocs={retryingDocs}
        refreshing={refreshing}
        copiedSummary={copiedSummary}
        stageActions={stageActions}
        onTrack={handleTrackClick}
        onWatch={onWatch}
        onPass={onPass ? handlePassClick : undefined}
        onSetResultDate={onSetResultDate}
        onConfirmReview={() => void handleConfirmReview()}
        onToggleBookmark={onToggleBookmark}
        onFetchDocuments={() => void handleFetchDocuments()}
        onRetryDocuments={() => void handleRetryDocuments()}
        onRefreshTender={() => void handleRefreshTender()}
        onCopySummary={() => void handleCopySummary()}
        onDeleteRequest={() => setDeleteModalOpen(true)}
      />

      <div className="@container flex-1 space-y-6 overflow-y-auto p-6">
        {aiStatusMessage && (
          <div
            role="status"
            className={`flex items-center justify-between rounded-lg px-3 py-2 text-xs font-medium ${
              aiStatusMessage.isError ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-accent'
            }`}
          >
            <span>{aiStatusMessage.text}</span>
            <button onClick={() => setAiStatusMessage(null)} className="ml-3 cursor-pointer font-semibold underline">
              Dismiss
            </button>
          </div>
        )}

        {amendments.length > 0 && (
          <div className="rounded-xl bg-warn-soft p-4">
            <div className="mb-2 flex items-center gap-2 text-sm font-bold text-warn">
              <TriangleAlert className="h-4 w-4" /> This tender was amended
            </div>
            <div className="space-y-2">
              {amendments.map(log => (
                <div
                  key={log.id}
                  className="flex items-start justify-between gap-3 rounded-lg bg-surface p-3 text-body-sm"
                >
                  <div>
                    <div className="font-semibold">{humanizeCode(log.change_type)}</div>
                    <div className="mt-0.5 text-ink-muted">
                      {log.previous_value && <>Was: {log.previous_value} → </>}
                      <span className="font-medium text-ink">Now: {log.new_value}</span>
                    </div>
                  </div>
                  {!log.is_acknowledged && (
                    <Button size="sm" onClick={() => onAcknowledgeCorrigendum(log.id)}>
                      Got it
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {(currentTender.pipeline_status === 'Under Review' ||
          currentTender.pipeline_status === 'Preparing Bid' ||
          currentTender.pipeline_status === 'Submitted' ||
          currentTender.pipeline_status === 'Won' ||
          currentTender.pipeline_status === 'Lost' ||
          Boolean(currentTender.gap_report)) && (
          <Tabs
            label="Tender workspace sections"
            value={detailTab}
            onChange={setDetailTab}
            items={[
              { id: 'overview', label: 'Overview' },
              { id: 'gaps', label: 'Gaps & team' },
              ...(currentTender.pipeline_status === 'Under Review' ||
              currentTender.pipeline_status === 'Preparing Bid' ||
              currentTender.pipeline_status === 'Submitted' ||
              currentTender.pipeline_status === 'Won' ||
              currentTender.pipeline_status === 'Lost'
                ? [{ id: 'studio' as const, label: 'Proposal Studio' }]
                : [])
            ]}
          />
        )}

        {detailTab === 'gaps' && (
          <ComplianceGapSection
            tender={currentTender}
            onOpenVault={onOpenVault}
            onTenderUpdated={updated => {
              setCurrentTender(updated);
              onTenderUpdated?.(updated);
            }}
          />
        )}

        {detailTab === 'studio' && <ProposalStudioSection key={currentTender.id} tender={currentTender} />}

        {detailTab === 'overview' && (
          /*
            Wide detail panes (container ≥ 1000px, e.g. the Inbox at ≥1920px) split into a reading column
            (max 900px) and a side column with Documents and Notes. Narrower panes stack every section in
            the original order: the two groups use `display: contents` and the sections carry `order`.
          */
          <div
            data-testid="detail-overview"
            className="flex flex-col gap-6 @min-[1000px]:grid @min-[1000px]:grid-cols-[minmax(0,900px)_minmax(280px,1fr)] @min-[1000px]:items-start"
          >
            <div className="contents @min-[1000px]:flex @min-[1000px]:min-w-0 @min-[1000px]:flex-col @min-[1000px]:gap-6">
              {/* Fact Strip */}
              <div className="order-1 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Fact label="Estimated value" value={currentTender.estimated_value || 'Not disclosed'} mono />
                <Fact
                  label="Published"
                  value={
                    currentTender.publish_date
                      ? new Date(currentTender.publish_date).toLocaleDateString('en-GB')
                      : 'Not stated'
                  }
                  mono
                />
                <Fact label="Match" value={`${currentTender.match_score || 0}%`} mono />
              </div>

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
                  onAnalyzeWithAi={() => void handleAnalyzeWithAi()}
                  onTenderSaved={updated => {
                    setCurrentTender(updated);
                    onTenderUpdated?.(updated);
                  }}
                  onStatusMessage={setAiStatusMessage}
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
            </div>

            <div
              data-testid="detail-side-column"
              className="contents @min-[1000px]:flex @min-[1000px]:min-w-0 @min-[1000px]:flex-col @min-[1000px]:gap-6"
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
                  onUploadFile={handleFileUpload}
                />
              </div>

              <div className="order-6">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-ink-muted">Notes</h3>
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
                  onChange={e => {
                    hasPendingNotesRef.current = true;
                    setNotes(e.target.value);
                  }}
                  onBlur={() => void saveNotes()}
                  rows={4}
                  placeholder="Bank guarantee, partner contacts, site visit dates…"
                  className="w-full rounded-lg border border-line bg-surface p-3 text-sm placeholder:text-ink-muted"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      <DeleteTenderModal
        tender={currentTender}
        isOpen={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        onConfirmDelete={confirmDeleteTender}
      />
    </div>
  );
}
