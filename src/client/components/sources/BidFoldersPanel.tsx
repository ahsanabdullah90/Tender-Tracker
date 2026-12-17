import { useCallback, useEffect, useState } from 'react';
import { FolderOpen, FolderPlus, FolderSearch, FolderSync, RotateCw } from 'lucide-react';
import type { BidFolderProblem, BidFolderSummary, BrowseFolderResult } from '../../../shared/bidFolderTypes';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { asErrorLike } from '../../../shared/errors.js';
import { Notice } from '../../ui/panels';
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
  const [busy, setBusy] = useState(false);
  const [otherPc, setOtherPc] = useState<{ hostname: string; message: string } | null>(null);

  const apply = useCallback((data: BidFolderSummary) => {
    if (!data?.settings) return;
    setSummary(data);
    setRoot(data.settings.root);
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

  const save = async (update: { enabled?: boolean; root?: string; confirmOtherPc?: boolean }, done: string) => {
    setBusy(true);
    try {
      apply(await apiMutate<BidFolderSummary>('/api/tenders/bid-folders/settings', 'PUT', update));
      setOtherPc(null);
      onMessage(done);
    } catch (errCaught) {
      const err = errCaught as { data?: { code?: string; hostname?: string } };
      if (err?.data?.code === 'BID_FOLDERS_ON_OTHER_PC') {
        setOtherPc({ hostname: err.data.hostname || 'another PC', message: asErrorLike(errCaught).message });
      } else {
        onMessage(asErrorLike(errCaught).message || 'Could not save OneDrive folder settings.');
      }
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

  const browseRoot = async () => {
    setBusy(true);
    try {
      const picked = await apiMutate<BrowseFolderResult>('/api/tenders/bid-folders/browse', 'POST');
      if (picked.unsupported) {
        onMessage('Folder picker is only available on Windows. Type the path directly instead.');
        return;
      }
      if (!picked.cancelled && picked.path) {
        setRoot(picked.path);
        apply(await apiMutate<BidFolderSummary>('/api/tenders/bid-folders/settings', 'PUT', { root: picked.path }));
        setOtherPc(null);
        onMessage('Folder location saved.');
      }
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not open folder picker.');
    } finally {
      setBusy(false);
    }
  };

  const openRoot = async () => {
    setBusy(true);
    try {
      await apiMutate<{ success: boolean }>('/api/tenders/bid-folders/open-root', 'POST');
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not open the Opportunities folder.');
    } finally {
      setBusy(false);
    }
  };

  const createStageFolders = async () => {
    setBusy(true);
    try {
      const res = await apiMutate<BidFolderSummary & { created?: string[] }>(
        '/api/tenders/bid-folders/create-stage-folders',
        'POST'
      );
      apply(res);
      const created = res.created ?? [];
      onMessage(
        created.length > 0 ? `Created stage folders: ${created.join(', ')}.` : 'All stage folders already exist.'
      );
    } catch (errCaught) {
      onMessage(asErrorLike(errCaught).message || 'Could not create stage folders.');
    } finally {
      setBusy(false);
    }
  };

  if (!summary) return null;
  const { settings } = summary;
  const dirty = root !== settings.root;
  const missingStages = settings.missingStageFolders ?? [];

  return (
    <DataSection
      title="OneDrive bid folders"
      description="When you track a bid, the app makes a folder for it in the stage folder that matches its stage and copies its documents into 01 Tender Documents. Stages and folders stay in step both ways: change the stage here and the folder moves (To Be Decided, Planned, In Progress, Submitted, and Closed only for Won, Lost or Cancelled); move the folder in OneDrive and the bid's stage follows (a folder moved to Closed asks you to set the result). Only your own Pass or Delete sends a folder to the Recycle Bin; the background check never removes anything, and nothing is ever moved out of Closed."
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

        {otherPc && (
          <Notice tone="warn" onDismiss={() => setOtherPc(null)}>
            <span className="flex flex-wrap items-center gap-3">
              <span>{otherPc.message}</span>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void save({ enabled: true, confirmOtherPc: true }, 'OneDrive bid folders are on.')}
              >
                Run them on this PC anyway
              </Button>
            </span>
          </Notice>
        )}

        <Field
          label="Opportunities folder"
          hint="Holds the stage folders To Be Decided, Planned, In Progress, Submitted and Closed. The app never creates them automatically; an old Applied folder counts as Submitted until you rename it."
        >
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={root}
              onChange={e => setRoot(e.target.value)}
              spellCheck={false}
              className={`${FIELD_INPUT_CLASS} min-w-0 flex-1 font-mono`}
            />
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void browseRoot()}>
              <FolderSearch aria-hidden="true" className="h-3.5 w-3.5" /> Browse…
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !settings.root || !settings.rootExists}
              onClick={() => void openRoot()}
            >
              <FolderOpen aria-hidden="true" className="h-3.5 w-3.5" /> Open folder
            </Button>
          </div>
        </Field>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={busy || !dirty}
            onClick={() => void save({ root }, 'Folder location saved.')}
          >
            Save location
          </Button>
          <Button size="sm" disabled={busy || !settings.enabled} onClick={() => void checkNow()}>
            <RotateCw aria-hidden="true" className="h-3.5 w-3.5" /> Check folders now
          </Button>
        </div>

        {settings.rootExists && missingStages.length > 0 && (
          <Notice tone="info">
            <span className="flex flex-wrap items-center gap-3">
              <span>Missing stage folders: {missingStages.join(', ')}.</span>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void createStageFolders()}>
                <FolderPlus aria-hidden="true" className="h-3.5 w-3.5" /> Create stage folders
              </Button>
            </span>
          </Notice>
        )}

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
        <ProblemList
          testId="bid-folders-misplaced"
          title="Not directly inside a stage folder (the app cannot keep their stage in step)"
          items={summary.misplaced ?? []}
        />
        <ProblemList
          testId="bid-folders-duplicates"
          title="Two folders carry the same bid (move your files into one of them; the app uses the first it finds)"
          items={summary.duplicates ?? []}
        />
      </div>
    </DataSection>
  );
}

function ProblemList({ title, items, testId }: { title: string; items: BidFolderProblem[]; testId: string }) {
  if (items.length === 0) return null;
  return (
    <div data-testid={testId} className="text-sm">
      <p className="font-semibold text-warn">{title}</p>
      <ul className="mt-1 space-y-0.5">
        {items.map(item => (
          <li
            key={`${item.tenderId}:${item.path}`}
            className="font-mono text-xs [overflow-wrap:anywhere]"
            title={item.path}
          >
            {item.path}
          </li>
        ))}
      </ul>
    </div>
  );
}
