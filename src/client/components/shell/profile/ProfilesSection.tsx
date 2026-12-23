import { useState } from 'react';
import { asErrorLike } from '../../../../shared/errors.js';
import type { ProfileSummary } from '../../../../shared/profileAdmin';
import { Button, Chip, FIELD_INPUT_CLASS, Panel } from '../../../ui';
import { Dialog } from '../../../ui/overlays';
import { Notice } from '../../../ui/panels';
import { apiMutate } from '../../../utils/apiClient';
import { AddProfileDialog } from './AddProfileDialog';
import { BackfillPanel } from './BackfillPanel';
import { useProfiles } from './ProfileProvider';

/**
 * Settings & data → General → Profiles (P-3): the profiles, a way to rename one, and "+ Add profile". With one profile
 * this is the only place the app mentions profiles at all. A profile that has not taken up its old tenders shows a
 * button to answer that question.
 */
export function ProfilesSection() {
  const { profiles, activeId, refresh, switchTo } = useProfiles();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [backfillFor, setBackfillFor] = useState<ProfileSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saveName = async () => {
    if (!renaming) return;
    try {
      await apiMutate(`/api/profiles/${encodeURIComponent(renaming.id)}`, 'PATCH', { name: renaming.name });
      setRenaming(null);
      setError(null);
      await refresh();
    } catch (err) {
      setError(asErrorLike(err)?.message || 'Could not rename the profile.');
    }
  };

  return (
    <Panel className="space-y-3 p-5" data-testid="profiles-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold">Profiles</h2>
          <p className="text-xs text-ink-muted">
            A profile is one line of work with its own keywords, rules and decisions. Listings and documents stay
            shared.
          </p>
        </div>
        <Button onClick={() => setAdding(true)}>+ Add profile</Button>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
      <ul className="divide-y divide-line rounded-lg border border-line">
        {profiles.map(p => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            {renaming?.id === p.id ? (
              <form
                className="flex items-center gap-2"
                onSubmit={e => {
                  e.preventDefault();
                  void saveName();
                }}
              >
                <input
                  aria-label="Profile name"
                  className={FIELD_INPUT_CLASS}
                  value={renaming.name}
                  maxLength={60}
                  onChange={e => setRenaming({ id: p.id, name: e.target.value })}
                />
                <Button type="submit" size="sm" variant="primary">
                  Save
                </Button>
                <Button size="sm" onClick={() => setRenaming(null)}>
                  Cancel
                </Button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-ink">{p.name}</span>
                {p.id === activeId && <Chip tone="accent">Active here</Chip>}
                <span className="text-xs text-ink-muted">{p.tender_count} tenders</span>
              </div>
            )}
            {renaming?.id !== p.id && (
              <div className="flex gap-2">
                {p.backfill_pending && (
                  <Button size="sm" onClick={() => setBackfillFor(p)}>
                    Old tenders…
                  </Button>
                )}
                {p.id !== activeId && (
                  <Button size="sm" onClick={() => switchTo(p.id)}>
                    Switch here
                  </Button>
                )}
                <Button size="sm" onClick={() => setRenaming({ id: p.id, name: p.name })}>
                  Rename
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <AddProfileDialog
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={() => void refresh()}
        onSwitch={switchTo}
      />
      <Dialog
        open={backfillFor !== null}
        onClose={() => setBackfillFor(null)}
        title="Old tenders"
        footer={<Button onClick={() => setBackfillFor(null)}>Close</Button>}
      >
        {backfillFor && (
          <BackfillPanel
            profileId={backfillFor.id}
            profileName={backfillFor.name}
            onDone={() => {
              setBackfillFor(null);
              void refresh();
            }}
          />
        )}
      </Dialog>
    </Panel>
  );
}
