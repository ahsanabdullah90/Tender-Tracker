import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Tender,
  CorrigendumLog,
  DocumentQueueStatus,
  isPostSubmissionStatus,
  isPreSubmissionStatus
} from '../../../shared/types';
import { Tabs } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { useLatestRef } from '../../utils/hooks';
import { asList } from '../../utils/format';
import { TenderConfirmDialog } from '../pipeline/TenderConfirmDialog';
import { deadlineProvenance, getTenderDocProcessingState, hasAutoFetchableDocuments } from './detailHelpers';
import { DetailHeader } from './DetailHeader';
import { ComplianceGapSection } from './ComplianceGapSection';
import { ProposalStudioSection } from './ProposalStudioSection';
import { TenderChatSection } from './TenderChatSection';
import { AmendmentsBanner } from './AmendmentsBanner';
import { TenderChangeHistory } from '../alerts/TenderChangeHistory';
import { DetailOverview, type NoteSaveState } from './DetailOverview';
import { DateSources } from './DateSources';
import type { PriorityModelStatus } from './priority';
import { createDetailActions, readMutationError } from './tenderActions';

/** Stages where the Gaps & team and Proposal Studio tabs apply. */
export { getTenderDocProcessingState };

/** How long a tender must stay selected before its documents are fetched automatically (CL-6). */
const AUTO_FETCH_DWELL_MS = 700;

interface DetailProps {
  tender: Tender;
  corrigenda: CorrigendumLog[];
  docQueue?: DocumentQueueStatus;
  priorityModel?: PriorityModelStatus | null;
  onTrack?: () => void;
  onPass?: () => void;
  onWatch?: () => void;
  stageActions?: React.ReactNode;
  onKeepInInbox?: () => void;
  onSetResultDate?: (date: string | null) => void;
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
  priorityModel,
  onTrack,
  onPass,
  onWatch,
  stageActions,
  onKeepInInbox,
  onSetResultDate,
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
  const [noteState, setNoteState] = useState<NoteSaveState>('idle');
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
  const [detailTab, setDetailTab] = useState<'overview' | 'gaps' | 'studio' | 'chat'>('overview');
  const inBidStage =
    isPreSubmissionStatus(currentTender.pipeline_status) || isPostSubmissionStatus(currentTender.pipeline_status);
  const showGaps = inBidStage || Boolean(currentTender.gap_report);
  const hasChatDocs = (currentTender.cached_dossiers || []).length > 0;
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
    const controller = new AbortController();
    const targetTenderId = tenderId;
    // Wait until the row has stayed selected for a moment, so holding j/k through the list does not
    // start a server-side download for every row passed over (CL-6).
    const dwell = setTimeout(() => {
      autoFetchedIds.add(targetTenderId);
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
    }, AUTO_FETCH_DWELL_MS);

    return () => {
      clearTimeout(dwell);
      controller.abort();
      if (!completed) {
        autoFetchedIds.delete(targetTenderId);
      }
      setFetchingDocs(false);
    };
  }, [tenderId, tenderRef, onTenderDeletedRef, onTenderUpdatedRef]);

  const amendments = corrigenda.filter(c => c.tender_id === currentTender.id);

  /** Saves notes for `targetId` unless already saved; shared by the debounce and the explicit saves. */
  const persistNotes = useCallback(
    async (targetId: string, value: string) => {
      if (value === lastSavedNotesRef.current) return;
      setNoteState('saving');
      try {
        await onSaveNotesRef.current(targetId, value);
        if (prevTenderIdRef.current === targetId) {
          lastSavedNotesRef.current = value;
          setNoteState('saved');
        }
      } catch {
        if (prevTenderIdRef.current === targetId) {
          hasPendingNotesRef.current = true;
          setNoteState('failed');
        }
      }
    },
    [onSaveNotesRef]
  );

  const saveNotes = async (notesToSave: string = notes) => {
    hasPendingNotesRef.current = false;
    await persistNotes(currentTender.id, notesToSave);
  };

  useEffect(() => {
    if (notes === lastSavedNotesRef.current) return;
    const targetId = currentTender.id;
    const pendingValue = notes;
    const timer = setTimeout(() => {
      hasPendingNotesRef.current = false;
      void persistNotes(targetId, pendingValue);
    }, 700);
    return () => clearTimeout(timer);
  }, [notes, currentTender.id, persistNotes]);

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

  // Built on demand inside handlers so the refs are read only outside render.
  const actions = () =>
    createDetailActions({
      targetId: currentTender.id,
      prevTenderIdRef,
      setCurrentTender,
      setAiStatusMessage,
      onTenderDeletedRef,
      onTenderUpdatedRef
    });

  const handleFetchDocuments = () =>
    actions().runTenderPostAction(
      'fetch-documents',
      setFetchingDocs,
      data => data.message || `Fetched ${data.newlyFetched} document(s) from portal.`,
      'Failed to fetch documents from portal.',
      'Error connecting to document fetch service.'
    );

  const handleAnalyzeWithAi = () =>
    actions().runTenderPostAction(
      'analyze',
      setAnalyzing,
      data => data.message || 'Tender summary extracted with AI.',
      'Could not analyze tender with AI.',
      'Failed to reach AI extraction service.'
    );

  const handleRefreshTender = () =>
    actions().runTenderPostAction(
      'refresh',
      setRefreshing,
      data => data.message || 'Tender information refreshed from portal.',
      'Could not refresh tender from portal.',
      'Failed to refresh tender from portal.'
    );

  const handleFileUpload = (file: File, clientDocument = true) =>
    actions().handleFileUpload(file, setUploadingFile, clientDocument);
  const handleConfirmReview = () => actions().handleConfirmReview(setReviewBusy);
  const handleRetryDocuments = () => actions().handleRetryDocuments(setRetryingDocs);

  const provenance = deadlineProvenance(currentTender);
  const docState = getTenderDocProcessingState(currentTender, docQueue, fetchingDocs);

  const confirmDeleteTender = async (tenderId: string, deleteReason?: string) => {
    try {
      await apiMutate(`/api/tenders/${tenderId}`, 'DELETE', deleteReason ? { reason: deleteReason } : undefined);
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
        onKeepInInbox={onKeepInInbox}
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
          <AmendmentsBanner
            amendments={amendments}
            tenderId={currentTender.id}
            dossiers={asList(currentTender.cached_dossiers)}
          />
        )}
        <TenderChangeHistory key={`history-${currentTender.id}`} tenderId={currentTender.id} />

        {(showGaps || hasChatDocs) && (
          <Tabs
            label="Tender workspace sections"
            value={detailTab}
            onChange={setDetailTab}
            items={[
              { id: 'overview', label: 'Overview' },
              ...(showGaps ? [{ id: 'gaps' as const, label: 'Gaps & team' }] : []),
              ...(inBidStage ? [{ id: 'studio' as const, label: 'Proposal Studio' }] : []),
              ...(hasChatDocs ? [{ id: 'chat' as const, label: 'Chat' }] : [])
            ]}
          />
        )}

        {detailTab === 'chat' && <TenderChatSection key={`chat-${currentTender.id}`} tender={currentTender} />}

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

        {detailTab === 'studio' && (
          <ProposalStudioSection
            key={`studio-${currentTender.id}`}
            tender={currentTender}
            onTenderUpdated={updated => {
              setCurrentTender(updated);
              onTenderUpdated?.(updated);
            }}
          />
        )}

        {detailTab === 'overview' && <DateSources key={`dates-${currentTender.id}`} tenderId={currentTender.id} />}

        {detailTab === 'overview' && (
          <DetailOverview
            tender={currentTender}
            docState={docState}
            priorityModel={priorityModel}
            analyzing={analyzing}
            fetchingDocs={fetchingDocs}
            uploadingFile={uploadingFile}
            notes={notes}
            noteState={noteState}
            onAnalyzeWithAi={() => void handleAnalyzeWithAi()}
            onTenderSaved={updated => {
              setCurrentTender(updated);
              onTenderUpdated?.(updated);
            }}
            onStatusMessage={setAiStatusMessage}
            onUploadFile={handleFileUpload}
            onNotesChange={value => {
              hasPendingNotesRef.current = true;
              setNotes(value);
            }}
            onNotesBlur={() => void saveNotes()}
            onOpenTender={onOpenTender}
          />
        )}
      </div>
      <TenderConfirmDialog
        kind="delete"
        tender={currentTender}
        isOpen={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        onConfirm={confirmDeleteTender}
      />
    </div>
  );
}
