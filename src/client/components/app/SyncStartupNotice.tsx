/**
 * Start-up warnings about the other PC (UP-9): the app is open there too, or it pushed a newer OneDrive snapshot.
 * The status is asked again every minute and when the window gets focus, so that push shows up while this PC runs.
 */
import { useEffect, useState } from 'react';
import type { OneDriveOpenNote, OneDriveSyncStatus } from '../../../shared/types';
import { Notice } from '../../ui/panels';
import { apiJson } from '../../utils/apiClient';
import { formatRelativeAge } from '../../utils/format';

const RECHECK_MS = 60_000;
// Notes are refreshed every 10 minutes: an older one may be left over from a power cut.
const RECENT_MS = 30 * 60_000;

/** Words the warning from when the other PC was last seen, with what to do about it. */
export function otherPcWarning(other: OneDriveOpenNote): string {
  const seen = formatRelativeAge(other.seenAt);
  const where =
    Date.now() - Date.parse(other.seenAt) < RECENT_MS
      ? `Tender Tracker is also open on ${other.hostname} (last seen ${seen}).`
      : `Tender Tracker was open on ${other.hostname}, last seen ${seen}.`;
  return `${where} Close it there, then pull its changes here before you work.`;
}

export function SyncStartupNotice({ onReview }: { onReview: () => void }) {
  const [status, setStatus] = useState<OneDriveSyncStatus | null>(null);
  // What the operator dismissed: a later snapshot or a new session on the other PC shows again.
  const [hidden, setHidden] = useState({ update: '', open: '' });

  useEffect(() => {
    let active = true;
    const check = () => {
      apiJson<OneDriveSyncStatus>('/api/sync/onedrive/status')
        .then(s => {
          if (active) setStatus(s ?? null);
        })
        .catch(() => {
          /* best-effort check; ignore when offline or in unit tests */
        });
    };
    check();
    const timer = window.setInterval(check, RECHECK_MS);
    window.addEventListener('focus', check);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, []);

  const other = status?.otherPcOpen;
  const openKey = other ? `${other.hostname} ${other.openedAt}` : '';
  const update = status?.updateAvailable ? status.remoteManifest : null;
  return (
    <>
      {other && hidden.open !== openKey && (
        <div className="mx-6 mt-3">
          <Notice tone="warn" onDismiss={() => setHidden(h => ({ ...h, open: openKey }))}>
            {otherPcWarning(other)}
          </Notice>
        </div>
      )}
      {update && hidden.update !== update.publishedAt && (
        <div className="mx-6 mt-3">
          <Notice tone="warn" onDismiss={() => setHidden(h => ({ ...h, update: update.publishedAt }))}>
            <span className="flex flex-wrap items-center gap-3">
              <span>
                Newer OneDrive snapshot from <strong>{update.hostname}</strong> ({update.tenderCount} tenders). Pull it
                before you work.
              </span>
              <button
                type="button"
                onClick={() => {
                  setHidden(h => ({ ...h, update: update.publishedAt }));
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
