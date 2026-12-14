import type { OpportunityStatus, Tender } from '../../../shared/types';
import type { TriageContext } from '../../../shared/triageTypes';
import { errorMessageOf, useToast } from '../../ui';
import { pipelineStatusLabel } from '../../utils/format';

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

/** How long the Undo offer stays up after a Track, Watch or Pass. */
const TRIAGE_UNDO_MS = 6000;

/**
 * Track / Watch / Pass from the Inbox: moves the selection to the next row, offers Undo in the
 * app's shared toast (the same one the Pipeline uses), and rolls the selection back with an error
 * toast if the change fails.
 */
export function useInboxTriage(deps: TriageDeps) {
  const toast = useToast();

  const undo = async (tender: Tender) => {
    try {
      await deps.onStatusChange(tender.id, tender.pipeline_status, deps.contextFor(tender));
    } catch (err) {
      toast.error("Couldn't undo the move", errorMessageOf(err));
      return;
    }
    deps.onUndone(tender);
  };

  const act = (tender: Tender, status: OpportunityStatus, passReason?: string) => {
    const prevSelectedId = deps.selectedId;
    const index = deps.ordered.findIndex(t => t.id === tender.id);
    const next = deps.ordered[index + 1] ?? deps.ordered[index - 1] ?? null;
    deps.setSelectedId(next ? next.id : null);
    deps.markViewed(tender.id);

    const toastId = `inbox-move-${tender.id}`;
    toast.success(`Moved to ${pipelineStatusLabel(status)}`, tender.title, {
      id: toastId,
      durationMs: TRIAGE_UNDO_MS,
      action: { label: 'Undo', onClick: () => void undo(tender) }
    });

    const context = passReason ? { ...deps.contextFor(tender), pass_reason: passReason } : deps.contextFor(tender);
    const res = deps.onStatusChange(tender.id, status, context);
    if (res && typeof res.then === 'function') {
      void res.catch(err => {
        deps.setSelectedId(prevSelectedId);
        toast.error(`Couldn't move the tender to ${pipelineStatusLabel(status)}`, errorMessageOf(err), { id: toastId });
      });
    }
  };

  return { act };
}
