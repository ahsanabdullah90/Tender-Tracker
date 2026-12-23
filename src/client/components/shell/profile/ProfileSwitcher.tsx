import { useState } from 'react';
import { UserRound } from 'lucide-react';
import { AddProfileDialog } from './AddProfileDialog';
import { useProfiles } from './ProfileProvider';

const SELECT_CLASS =
  'w-full cursor-pointer rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm font-semibold text-ink';

/**
 * The sidebar's profile switcher (P-3). It appears only with two or more profiles, so a one-profile app looks exactly
 * as before; Settings & data → General is where the first extra profile is added.
 */
export function ProfileSwitcher() {
  const { profiles, activeId, switchTo, refresh } = useProfiles();
  const [adding, setAdding] = useState(false);
  if (profiles.length < 2 || !activeId) return null;

  return (
    <div className="px-3 pb-2" data-testid="profile-switcher">
      <label className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-ink-muted" htmlFor="profile-select">
        <UserRound className="h-3.5 w-3.5" aria-hidden="true" />
        Profile
      </label>
      <select
        id="profile-select"
        className={SELECT_CLASS}
        value={activeId}
        onChange={e => {
          if (e.target.value === '__add__') setAdding(true);
          else if (e.target.value !== activeId) switchTo(e.target.value);
        }}
      >
        {profiles.map(p => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value="__add__">+ Add profile…</option>
      </select>
      <AddProfileDialog
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={() => void refresh()}
        onSwitch={switchTo}
      />
    </div>
  );
}
