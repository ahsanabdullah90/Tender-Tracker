import { useCallback, useEffect, useState } from 'react';
import { FolderSync, RotateCw } from 'lucide-react';
import type { BidFolderSummary } from '../../../shared/bidFolderTypes';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { asErrorLike } from '../../../shared/errors.js';
import { DataSection, Field } from './shared';

/** Settings: OneDrive bid folders (tracked bids get a folder with their documents; Pass sends it to the Recycle Bin). */
export function BidFoldersPanel({
  active = true,
  onMessage
}: {
  /** Loads only once the section is shown, so other Settings sections make no extra request. */
  active?: boolean;
  onMessage: (msg: string) => void;
}) {
  const [summary, setSummary] = useState<BidFolderSummary | null>(null);
  const [root, setRoot] = useState('');
  const [inbox, setInbox] = useState('');
  const [busy, setBusy] = useState(false);

  const apply = useCallback((data: BidFolderSummary) => {
    if (!data?.settings) return;
    setSummary(data);
    setRoot(data.settings.root);
    setInbox(data.settings.inboxSubfolder);
  }, []);

  const load = useCallback(async () => {
    try {
      apply(await apiJson<BidFolderSummary>('/api/tenders/bid-folders'));
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not load OneDrive folder settings.');
    }
  }, [apply, onMessage]);

  useEffect(() => {
    if (!active) return;
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void load();
  }, [active, load]);

  const save = async (update: { enabled?: boolean; root?: string; inboxSubfolder?: string }, done: string) => {
    setBusy(true);
    try {
      apply(await apiMutate<BidFolderSummary>('/api/tenders/bid-folders/settings', 'PUT', update));
      onMessage(done);
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not save OneDrive folder settings.');
    } finally {
      setBusy(false);
    }
  };

  const checkNow = async () => {
    setBusy(true);
    try {
      apply(await apiMutate<BidFolderSummary>('/api/tenders/bid-folders/sync', 'POST'));
      onMessage('OneDrive bid folders checked.');
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not check the folders.');
    } finally {
      setBusy(false);
    }
  };

  if (!summary) return null;
  const { settings } = summary;
  const dirty = root !== settings.root || inbox !== settings.inboxSubfolder;

  return (
    <DataSection
      title="OneDrive bid folders"
      description="When you track a bid, the app makes a folder for it in OneDrive and copies its documents into 01 Tender Documents. You can move the folder to any subfolder; the app still finds it. Passing a bid or sending it back to the Inbox moves its whole folder to the Recycle Bin. Won and Lost bids are left alone."
    >
      <div className="space-y-4">
        <label className="flex items-center gap-3 text-sm font-semibold">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={busy}
            onChange={e =>
              void save(
                { enabled: e.target.checked },
                e.target.checked ? 'OneDrive bid folders are on.' : 'OneDrive bid folders are off.'
              )
            }
            className="h-4 w-4 cursor-pointer accent-[var(--color-accent)]"
          />
          Make a OneDrive folder for every tracked bid
        </label>

        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_14rem]">
          <Field label="Opportunities folder" hint="Bid folders are found anywhere inside this folder.">
            <input
              value={root}
              onChange={e => setRoot(e.target.value)}
              spellCheck={false}
              className={`${FIELD_INPUT_CLASS} font-mono`}
            />
          </Field>
          <Field label="New folders go in" hint="A subfolder of the Opportunities folder.">
            <input value={inbox} onChange={e => setInbox(e.target.value)} className={FIELD_INPUT_CLASS} />
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={busy || !dirty}
            onClick={() => void save({ root, inboxSubfolder: inbox }, 'Folder location saved.')}
          >
            Save location
          </Button>
          <Button size="sm" disabled={busy || !settings.enabled} onClick={() => void checkNow()}>
            <RotateCw aria-hidden="true" className="h-3.5 w-3.5" /> Check folders now
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="bid-folders-status">
          <FolderSync aria-hidden="true" className="h-4 w-4 text-ink-muted" />
          {!settings.enabled ? (
            <Chip>Off</Chip>
          ) : !settings.rootExists ? (
            <Chip tone="danger">Folder not found: {settings.root || 'no location set'}</Chip>
          ) : summary.errors.length ? (
            <Chip tone="warn">
              {summary.errors.length === 1 ? '1 folder needs' : `${summary.errors.length} folders need`} attention
            </Chip>
          ) : (
            <Chip tone="ok">
              {summary.folders} bid folder{summary.folders === 1 ? '' : 's'}, all up to date
            </Chip>
          )}
        </div>
        {summary.errors.length > 0 && (
          <ul className="space-y-1 text-sm text-warn">
            {summary.errors.map(e => (
              <li key={e.tenderId}>{e.message}</li>
            ))}
          </ul>
        )}
      </div>
    </DataSection>
  );
}
