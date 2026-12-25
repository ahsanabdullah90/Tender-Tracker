/** The one-tap drop reason of the qualify page (EX-1b). A tracked bid asks once more, because its folder moves. */
import { useState } from 'react';
import { asErrorLike } from '../../../../shared/errors.js';
import { isPostSubmissionStatus, isPreSubmissionStatus } from '../../../../shared/tenderStatus';
import { DROP_REASON_PRESETS } from '../../../../shared/triageTypes';
import type { Tender } from '../../../../shared/types';
import { apiMutate } from '../../../utils/apiClient';
import { Button } from '../../../ui';

export function QualifyDrop({ tender, onDropped }: { tender: Tender; onDropped: () => void }) {
  const [asking, setAsking] = useState<string | null>(null);
  const [dropped, setDropped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (dropped) return <p className="font-medium text-ok">Dropped: {dropped}.</p>;
  if (tender.pipeline_status === 'Passed' || isPostSubmissionStatus(tender.pipeline_status)) return null;
  const tracked = isPreSubmissionStatus(tender.pipeline_status);

  const drop = async (reason: string) => {
    setBusy(true);
    try {
      await apiMutate(`/api/tenders/${tender.id}/status`, 'PATCH', { status: 'Passed', pass_reason: reason });
      setError(null);
      setDropped(reason);
      onDropped();
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not drop the tender.');
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Drop this tender">
        <span className="font-semibold text-ink">Drop it, because:</span>
        {DROP_REASON_PRESETS.map(reason => (
          <Button
            key={reason}
            size="sm"
            disabled={busy}
            onClick={() => (tracked ? setAsking(reason) : void drop(reason))}
          >
            {reason}
          </Button>
        ))}
      </div>
      {asking && (
        <div className="flex flex-wrap items-center gap-2 rounded bg-warn-soft px-2.5 py-1.5 text-warn">
          <span>
            Drop this tracked bid ({asking})? Its OneDrive bid folder, if it has one, moves to the Recycle Bin.
          </span>
          <Button size="sm" variant="danger" disabled={busy} onClick={() => void drop(asking)}>
            Drop the bid
          </Button>
          <Button size="sm" disabled={busy} onClick={() => setAsking(null)}>
            Keep it
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
