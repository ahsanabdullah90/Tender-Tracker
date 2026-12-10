import { useCallback, useEffect, useState } from 'react';
import { FolderOpen, FolderPlus, TriangleAlert } from 'lucide-react';
import type { BidFolderStatus } from '../../../shared/bidFolderTypes';
import type { Tender } from '../../../shared/types';
import { Button } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { asErrorLike } from '../../../shared/errors.js';
import { BidFolderPicker, linkToFolder } from './BidFolderPicker';

const TRACKED_OR_DONE = ['Under Review', 'Planned', 'Preparing Bid', 'Submitted', 'Won', 'Lost'];

/** "Open folder" for a tracked bid's OneDrive folder, or "Make folder" for bids tracked before the feature. */
export function BidFolderButton({ tender }: { tender: Tender }) {
  const [status, setStatus] = useState<BidFolderStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const relevant = TRACKED_OR_DONE.includes(tender.pipeline_status);

  const load = useCallback(async () => {
    try {
      setStatus(await apiJson<BidFolderStatus>(`/api/tenders/${encodeURIComponent(tender.id)}/bid-folder`));
    } catch {
      /* status is optional decoration; leave the button hidden */
      setStatus(null);
    }
  }, [tender.id]);

  useEffect(() => {
    if (!relevant) return;
    // The folder is made in the background right after tracking; look again shortly after a stage change.
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void load();
    const timer = setTimeout(() => void load(), 2500);
    return () => clearTimeout(timer);
  }, [relevant, load, tender.pipeline_status, tender.cached_dossiers?.length]);

  if (!relevant || !status || status.state === 'disabled') return null;

  const run = async (url: string) => {
    setBusy(true);
    setError(null);
    try {
      const next = await apiMutate<BidFolderStatus | { success: boolean }>(url, 'POST');
      if ('state' in next) setStatus(next);
    } catch (errCaught) {
      setError(asErrorLike(errCaught).message || 'Could not reach the OneDrive folder.');
    } finally {
      setBusy(false);
    }
  };
  const base = `/api/tenders/${encodeURIComponent(tender.id)}/bid-folder`;
  const takeSuggested = async (folderPath: string) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await linkToFolder(tender.id, folderPath));
    } catch (errCaught) {
      setError(asErrorLike(errCaught).message || 'Could not use that folder.');
    } finally {
      setBusy(false);
    }
  };
  const picker = <BidFolderPicker tenderId={tender.id} onLinked={setStatus} />;

  if ((status.state === 'ok' || status.state === 'mismatch') && status.path) {
    return (
      <>
        <Button variant="ghost" onClick={() => void run(`${base}/open`)} disabled={busy} title={status.path}>
          <FolderOpen aria-hidden="true" className="h-4 w-4" /> Open folder
        </Button>
        {status.message && (
          <span className={`text-xs font-medium ${status.state === 'mismatch' ? 'text-warn' : 'text-ink-muted'}`}>
            {status.message}
          </span>
        )}
        {status.suggestion ? (
          <span
            className="inline-flex items-center gap-1.5 text-xs font-medium text-accent"
            data-testid="bid-folder-suggestion"
          >
            Looks like the same opportunity as {status.suggestion.name}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void takeSuggested(status.suggestion!.path)}
              disabled={busy}
            >
              Use that folder
            </Button>
          </span>
        ) : (
          picker
        )}
        {error && <span className="text-xs font-medium text-danger">{error}</span>}
      </>
    );
  }
  if (status.state === 'error') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warn" title={status.path ?? undefined}>
        <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5" /> OneDrive folder: {status.message}
      </span>
    );
  }
  if (status.state === 'pending') {
    return <span className="text-xs text-ink-muted">Making OneDrive folder…</span>;
  }
  if (tender.pipeline_status === 'Won' || tender.pipeline_status === 'Lost') return null;
  return (
    <>
      <Button
        variant="ghost"
        onClick={() => void run(base)}
        disabled={busy}
        title="Make a OneDrive folder for this bid and copy its documents"
      >
        <FolderPlus aria-hidden="true" className="h-4 w-4" /> Make folder
      </Button>
      {picker}
      {error && <span className="text-xs font-medium text-danger">{error}</span>}
    </>
  );
}
