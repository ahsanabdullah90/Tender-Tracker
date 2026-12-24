import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Tender, CorrigendumLog, DocumentQueueStatus, isInboxTenderStatus } from '../../../shared/types';
import { Button, DetailModal, errorMessageOf, useToast } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { pipelineStatusLabel } from '../../utils/format';
import { Detail } from './LazyDetail';

/**
 * Opens any tender by id, whatever its stage and whether or not it is in the list the current
 * screen has loaded (for example a Passed or long-closed tender reached from Agency History or
 * the command palette). The tender is read from GET /api/tenders/:id.
 */
export function StandaloneTenderDetail({
  tenderId,
  corrigenda,
  docQueue,
  onClose,
  onOpenTender,
  onShowInList,
  onSaveNotes,
  onOpenVault,
  onTenderUpdated,
  onTenderDeleted
}: {
  tenderId: string;
  corrigenda: CorrigendumLog[];
  docQueue?: DocumentQueueStatus;
  onClose: () => void;
  /** Opens another tender in this panel (Agency History links inside it). */
  onOpenTender: (tenderId: string) => void;
  /** Leaves the panel and shows the tender on its own screen (Inbox or Pipeline). */
  onShowInList: (tender: Tender) => void;
  onSaveNotes: (tenderId: string, notes: string) => Promise<void>;
  onOpenVault?: () => void;
  onTenderUpdated?: (tender: Tender) => void;
  onTenderDeleted?: (tenderId: string) => void;
}) {
  const toast = useToast();
  const [loaded, setLoaded] = useState<{ id: string; tender: Tender | null; error: string | null } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiJson<Tender>(`/api/tenders/${encodeURIComponent(tenderId)}`, { signal: controller.signal })
      .then(tender => setLoaded({ id: tenderId, tender, error: null }))
      .catch((err: unknown) => {
        if ((err as { name?: string } | null)?.name === 'AbortError') return;
        setLoaded({ id: tenderId, tender: null, error: errorMessageOf(err) });
      });
    return () => controller.abort();
  }, [tenderId]);

  const current = loaded?.id === tenderId ? loaded : null;
  const tender = current?.tender ?? null;

  const updateTender = (next: Tender) => {
    setLoaded(prev => (prev && prev.tender?.id === next.id ? { ...prev, tender: next } : prev));
    onTenderUpdated?.(next);
  };

  const toggleBookmark = async () => {
    if (!tender) return;
    try {
      const data = await apiMutate<{ is_bookmarked: number }>(`/api/tenders/${tender.id}/bookmark`, 'PATCH');
      updateTender({ ...tender, is_bookmarked: data.is_bookmarked });
    } catch (err) {
      toast.error("Couldn't change the bookmark", errorMessageOf(err));
    }
  };

  const saveNotes = async (id: string, notes: string) => {
    await onSaveNotes(id, notes);
    if (tender && tender.id === id) updateTender({ ...tender, status_notes: notes });
  };

  const listName = tender && isInboxTenderStatus(tender.pipeline_status) ? 'Inbox' : 'Pipeline';

  return (
    <DetailModal open onClose={onClose} title={tender?.title ?? (current?.error ? 'Tender unavailable' : 'Loading…')}>
      {!current ? (
        <p className="p-6 text-sm text-ink-muted" role="status">
          Loading tender…
        </p>
      ) : !tender ? (
        <p
          className="m-6 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger"
          role="alert"
          data-testid="standalone-tender-error"
        >
          Couldn't open that tender. {current.error}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="standalone-tender-detail">
          <Detail
            key={tender.id}
            tender={tender}
            corrigenda={corrigenda}
            docQueue={docQueue}
            stageActions={
              <Button size="sm" variant="secondary" onClick={() => onShowInList(tender)}>
                {pipelineStatusLabel(tender.pipeline_status)} · Show in {listName}{' '}
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            }
            onSaveNotes={saveNotes}
            onToggleBookmark={() => void toggleBookmark()}
            onOpenVault={onOpenVault}
            onTenderUpdated={updateTender}
            onTenderDeleted={id => {
              onClose();
              onTenderDeleted?.(id);
            }}
            onOpenTender={onOpenTender}
          />
        </div>
      )}
    </DetailModal>
  );
}
