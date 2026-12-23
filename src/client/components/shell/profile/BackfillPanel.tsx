import { useCallback, useEffect, useState } from 'react';
import { asErrorLike } from '../../../../shared/errors.js';
import type { BackfillPreview } from '../../../../shared/profileAdmin';
import { Button } from '../../../ui';
import { Notice } from '../../../ui/panels';
import { apiJson, apiMutate } from '../../../utils/apiClient';

/**
 * The question about old tenders for a profile (P-3, PR-8). Taking old tenders up gives each one an AI fit check, so the
 * operator first sees how many tenders and a rough cost, and nothing happens without an explicit yes.
 */
export function BackfillPanel({
  profileId,
  profileName,
  onDone
}: {
  profileId: string;
  profileName: string;
  /** Called after the operator answered (yes or not now), with how many tenders were added. */
  onDone: (added: number | null) => void;
}) {
  const [preview, setPreview] = useState<BackfillPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiJson<BackfillPreview>(`/api/profiles/${encodeURIComponent(profileId)}/backfill-preview`);
      if (data && typeof data.matching_listings === 'number') setPreview(data);
      setError(null);
    } catch (err) {
      setError(asErrorLike(err)?.message || 'Could not count the old tenders.');
    }
  }, [profileId]);

  // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
  useEffect(() => void load(), [load]);

  const answer = async (action: 'apply' | 'skip') => {
    setBusy(true);
    try {
      const res = await apiMutate<{ added?: number }>(
        `/api/profiles/${encodeURIComponent(profileId)}/backfill`,
        'POST',
        {
          action
        }
      );
      onDone(action === 'apply' ? (res.added ?? 0) : null);
    } catch (err) {
      setError(asErrorLike(err)?.message || 'Could not save your answer.');
    } finally {
      setBusy(false);
    }
  };

  const cost = preview ? preview.estimated_cost_usd.toFixed(2) : '';
  return (
    <div className="space-y-3 text-sm" data-testid="backfill-panel">
      <p className="text-ink">
        Should <span className="font-semibold">{profileName}</span> also take up the tenders already stored? Without
        this it only sees new listings from now on.
      </p>
      {error && <Notice tone="danger">{error}</Notice>}
      {!preview && !error && <p className="text-ink-muted">Counting the stored tenders…</p>}
      {preview && preview.group_count === 0 && (
        <Notice tone="info">
          This profile has no keyword groups yet, so none of the {preview.open_listings} open stored tenders can match.
          Add its keyword groups in Keywords, then come back to Settings &amp; data → General.
        </Notice>
      )}
      {preview && preview.group_count > 0 && (
        <p className="text-ink">
          {preview.matching_listings} of {preview.open_listings} open stored tenders match its keyword groups. Taking
          them up queues {preview.fit_checks} AI fit checks, roughly <span className="font-semibold">${cost}</span> (an
          estimate).
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={busy || !preview || preview.matching_listings === 0}
          onClick={() => void answer('apply')}
        >
          {preview && preview.matching_listings > 0
            ? `Take up ${preview.matching_listings} old tenders`
            : 'Take up old tenders'}
        </Button>
        <Button disabled={busy} onClick={() => void answer('skip')}>
          Not now
        </Button>
      </div>
    </div>
  );
}
