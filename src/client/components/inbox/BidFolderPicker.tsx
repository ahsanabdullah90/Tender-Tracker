import { useEffect, useState } from 'react';
import { FolderInput } from 'lucide-react';
import type { BidFolderCandidate, BidFolderStatus } from '../../../shared/bidFolderTypes';
import { Button, Dialog } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { asErrorLike } from '../../../shared/errors.js';

/** Links this listing to another listing's folder (one folder per opportunity) and returns the new status. */
export async function linkToFolder(tenderId: string, folderPath: string): Promise<BidFolderStatus> {
  return apiMutate<BidFolderStatus>(`/api/tenders/${encodeURIComponent(tenderId)}/bid-folder/link`, 'POST', {
    path: folderPath,
    replaceCurrent: true
  });
}

/**
 * "Use an existing opportunity folder": lists the app's OneDrive folders (name, stage, listings) so a new listing
 * of the same opportunity, such as the RFP after an EOI, goes into the folder the operator already works in.
 * An earlier round from the same buyer (folder name ending "(EOI)" or "(PQ)") is suggested first.
 */
export function BidFolderPicker({
  tenderId,
  onLinked
}: {
  tenderId: string;
  onLinked: (status: BidFolderStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  const [folders, setFolders] = useState<BidFolderCandidate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiJson<{ folders: BidFolderCandidate[] }>(`/api/tenders/${encodeURIComponent(tenderId)}/bid-folder/candidates`)
      .then(data => {
        if (!cancelled) setFolders(data.folders);
      })
      .catch(() => {
        /* the picker is optional; without candidates it stays hidden */
        if (!cancelled) setFolders([]);
      });
    return () => {
      cancelled = true;
    };
  }, [tenderId]);

  if (!folders || folders.length === 0) return null;
  const suggested = folders.find(f => f.suggested);

  const choose = async (folder: BidFolderCandidate) => {
    setBusy(true);
    setError(null);
    try {
      onLinked(await linkToFolder(tenderId, folder.path));
      setOpen(false);
    } catch (errCaught) {
      setError(asErrorLike(errCaught).message || 'Could not use that folder.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)} title="Use an existing opportunity folder">
        <FolderInput aria-hidden="true" className="h-4 w-4" /> Use existing folder
      </Button>
      {suggested && (
        <span className="text-xs font-medium text-accent" data-testid="bid-folder-suggested">
          Earlier round from this buyer: {suggested.name}
        </span>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Use an existing opportunity folder"
        subtitle="This listing joins the folder; only documents not already there are copied in."
      >
        <ul className="divide-y divide-line rounded-lg border border-line" aria-label="Opportunity folders">
          {folders.map(folder => (
            <li key={folder.path} className="flex items-start justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="font-semibold [overflow-wrap:anywhere]">
                  {folder.name}
                  {folder.suggested && (
                    <span className="ml-1.5 rounded bg-accent-soft px-1.5 py-0.5 text-2xs font-bold text-accent">
                      Suggested
                    </span>
                  )}
                </div>
                <div className="text-2xs text-ink-muted">
                  {folder.stage ?? 'Not in a stage folder'} ·{' '}
                  {folder.listings.map(l => l.reference || l.title).join(', ')}
                </div>
              </div>
              <Button size="sm" onClick={() => void choose(folder)} disabled={busy} aria-label={`Use ${folder.name}`}>
                Use
              </Button>
            </li>
          ))}
        </ul>
        {error && <p className="mt-2 text-xs font-medium text-danger">{error}</p>}
      </Dialog>
    </>
  );
}
