import { useState } from 'react';
import type { HealthPortalRow } from '../../../shared/healthReport';
import { Button, Chip, errorMessageOf } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { withProfileQuery } from '../../utils/profileContext';

/**
 * UP-3b: what the operator can do about a portal's "Layout changed?" alarm: look at the saved page, then accept the
 * new layout as normal.
 */
export function HealthLayoutActions({ portal, onAccepted }: { portal: HealthPortalRow; onAccepted: () => unknown }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/portals/${encodeURIComponent(portal.id)}`;

  const accept = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiMutate(`${url}/layout-ack`, 'POST');
      await onAccepted();
    } catch (err) {
      setError(errorMessageOf(err, 'Could not accept the new layout'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      {/* A blocked or empty portal shows that as its status, so the alarm is named here too. */}
      {portal.label !== 'Layout changed?' && <Chip tone="warn">Layout changed?</Chip>}
      <a
        className="text-xs font-semibold text-accent underline"
        href={withProfileQuery(`${url}/layout-snapshot`)}
        download
        aria-label={`Download saved page: ${portal.name}`}
      >
        Download saved page
      </a>
      <Button
        size="sm"
        variant="secondary"
        disabled={saving}
        aria-label={`Accept new layout: ${portal.name}`}
        onClick={() => void accept()}
      >
        Accept new layout
      </Button>
      {error && (
        <span role="alert" className="text-xs text-danger">
          {error}
        </span>
      )}
    </div>
  );
}
