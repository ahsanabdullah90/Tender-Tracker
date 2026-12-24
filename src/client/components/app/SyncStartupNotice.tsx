/**
 * Start-up warnings about the other PC (UP-9): the app is open there too, or it pushed a newer OneDrive snapshot.
 */
import { useEffect, useState } from 'react';
import type { OneDriveSyncStatus } from '../../../shared/types';
import { Notice } from '../../ui/panels';
import { apiJson } from '../../utils/apiClient';
import { formatDateTime } from '../../utils/format';

export function SyncStartupNotice({ onReview }: { onReview: () => void }) {
  const [status, setStatus] = useState<OneDriveSyncStatus | null>(null);
  const [hidden, setHidden] = useState({ update: false, open: false });

  useEffect(() => {
    let active = true;
    apiJson<OneDriveSyncStatus>('/api/sync/onedrive/status')
      .then(s => {
        if (active) setStatus(s ?? null);
      })
      .catch(() => {
        /* best-effort startup check; ignore when offline or in unit tests */
      });
    return () => {
      active = false;
    };
  }, []);

  const other = status?.otherPcOpen;
  const update = status?.updateAvailable ? status.remoteManifest : null;
  return (
    <>
      {other && !hidden.open && (
        <div className="mx-6 mt-3">
          <Notice tone="warn" onDismiss={() => setHidden(h => ({ ...h, open: true }))}>
            Tender Tracker is also open on <strong>{other.hostname}</strong> (since {formatDateTime(other.openedAt)}
            ). Close it there before working here, or one PC&apos;s changes will replace the other&apos;s.
          </Notice>
        </div>
      )}
      {update && !hidden.update && (
        <div className="mx-6 mt-3">
          <Notice tone="warn" onDismiss={() => setHidden(h => ({ ...h, update: true }))}>
            <span className="flex flex-wrap items-center gap-3">
              <span>
                Newer OneDrive snapshot from <strong>{update.hostname}</strong> ({update.tenderCount} tenders).
              </span>
              <button
                type="button"
                onClick={() => {
                  setHidden(h => ({ ...h, update: true }));
                  onReview();
                }}
                className="cursor-pointer font-semibold underline"
              >
                Review &amp; Pull
              </button>
            </span>
          </Notice>
        </div>
      )}
    </>
  );
}
