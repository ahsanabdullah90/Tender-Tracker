import { useEffect, useRef, useState } from 'react';
import type { OpportunityStatus, Tender } from '../../../shared/types';
import type { TriageContext } from '../../../shared/triageTypes';
import { errorMessageOf, useToast } from '../../ui';

export type InboxStatusChange = (tenderId: string, status: OpportunityStatus, context?: TriageContext) => Promise<void>;

interface TriageDeps {
  ordered: Tender[];
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  markViewed: (id: string) => void;
  onStatusChange: InboxStatusChange;
  /** Decision-log context (source, priority score, top-pick flag) for a Track/Pass/Watch. */
  contextFor: (tender: Tender) => TriageContext;
  /** After an undo, show the list the tender returned to (Watching or not). */
  onUndone: (tender: Tender) => void;
}

/**
 * Track / Watch / Pass from the Inbox: moves the selection to the next row, offers a 6-second
 * undo, and rolls the selection back with an error toast if the change fails.
 */
export function useInboxTriage(deps: TriageDeps) {
  const toast = useToast();
  const [undoItem, setUndoItem] = useState<{ tender: Tender; status: OpportunityStatus } | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    },
    []
  );

  const act = (tender: Tender, status: OpportunityStatus) => {
    const prevSelectedId = deps.selectedId;
    const index = deps.ordered.findIndex(t => t.id === tender.id);
    const next = deps.ordered[index + 1] ?? deps.ordered[index - 1] ?? null;
    deps.setSelectedId(next ? next.id : null);
    deps.markViewed(tender.id);

    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoItem({ tender, status });
    undoTimerRef.current = setTimeout(() => setUndoItem(null), 6000);

    const res = deps.onStatusChange(tender.id, status, deps.contextFor(tender));
    if (res && typeof res.then === 'function') {
      void res.catch(err => {
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        setUndoItem(null);
        deps.setSelectedId(prevSelectedId);
        toast.error(`Couldn't move the tender to ${status}`, errorMessageOf(err));
      });
    }
  };

  const handleUndo = async () => {
    if (!undoItem) return;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    const revertedTender = undoItem.tender;
    setUndoItem(null);
    try {
      await deps.onStatusChange(revertedTender.id, revertedTender.pipeline_status, deps.contextFor(revertedTender));
    } catch (err) {
      toast.error("Couldn't undo the move", errorMessageOf(err));
      return;
    }
    deps.onUndone(revertedTender);
  };

  return { act, undoItem, handleUndo };
}
