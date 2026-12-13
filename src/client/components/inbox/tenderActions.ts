import type { MutableRefObject } from 'react';
import { Tender } from '../../../shared/types';
import { apiMutate } from '../../utils/apiClient';
import { fileToBase64 } from '../../utils/format';

export type TenderMutationPayload = {
  expired?: boolean;
  tender?: Tender;
  message?: string;
  newlyFetched?: number;
  aiExtracted?: boolean;
  error?: string;
};

export type AiStatusMessage = { text: string; isError?: boolean } | null;

export const readMutationError = (err: unknown, apiFallback: string, networkFallback = apiFallback): string => {
  const data = (err as { data?: { error?: string; message?: string } } | null)?.data;
  if (data !== undefined) {
    return data?.error || data?.message || apiFallback;
  }
  return networkFallback;
};

export interface TenderActionContext {
  /** Id of the tender the action targets (the one shown when the action started). */
  targetId: string;
  /** Id of the tender currently shown; results for another tender are not shown. */
  prevTenderIdRef: MutableRefObject<string>;
  setCurrentTender: (tender: Tender) => void;
  setAiStatusMessage: (message: AiStatusMessage) => void;
  onTenderDeletedRef: MutableRefObject<((tenderId: string) => void) | undefined>;
  onTenderUpdatedRef: MutableRefObject<((tender: Tender) => void) | undefined>;
}

/**
 * Tender mutation handlers of the Detail pane (fetch/analyze/refresh, upload, review, retry).
 * Plain functions, not a hook (named so it can't be confused with the app-level `useTenderActions`).
 */
export function createDetailActions(ctx: TenderActionContext) {
  const { targetId, prevTenderIdRef, setCurrentTender, setAiStatusMessage, onTenderDeletedRef, onTenderUpdatedRef } =
    ctx;

  const runTenderPostAction = async (
    endpoint: string,
    setBusy: (busy: boolean) => void,
    successText: (data: TenderMutationPayload) => string,
    apiFallback: string,
    networkFallback = apiFallback
  ) => {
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

  const handleFileUpload = async (file: File, setUploadingFile: (busy: boolean) => void, clientDocument = true) => {
    setUploadingFile(true);
    setAiStatusMessage(null);
    try {
      const dataBase64 = await fileToBase64(file);
      const data = await apiMutate<TenderMutationPayload>(`/api/tenders/${targetId}/attachments`, 'POST', {
        filename: file.name,
        mimeType: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
        dataBase64,
        label: file.name,
        runAi: true,
        clientDocument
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

  const handleConfirmReview = async (setReviewBusy: (busy: boolean) => void) => {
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

  const handleRetryDocuments = async (setRetryingDocs: (busy: boolean) => void) => {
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

  return { runTenderPostAction, handleFileUpload, handleConfirmReview, handleRetryDocuments };
}
