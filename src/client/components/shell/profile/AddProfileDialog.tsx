import { useEffect, useState } from 'react';
import { asErrorLike } from '../../../../shared/errors.js';
import {
  DEFAULT_PROFILE_RULES,
  type NewProfileDefaults,
  type NewProfileInput,
  type ProfileSummary
} from '../../../../shared/profileAdmin';
import { Button, FIELD_INPUT_CLASS } from '../../../ui';
import { Dialog } from '../../../ui/overlays';
import { Notice } from '../../../ui/panels';
import { apiJson, apiMutate } from '../../../utils/apiClient';
import { BackfillPanel } from './BackfillPanel';

const MILLION = 1_000_000;

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-ink-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}

/**
 * "+ Add profile" (P-3): name, what the profile wants (the fit description), where its opportunity folders go, its own
 * M&R and minimum-value rules (starting from Profile 1's, editable here) and whether to copy keyword groups. Creating it
 * never takes old tenders up: the next step asks, showing the count and a rough AI cost (PR-8).
 */
export function AddProfileDialog({
  open,
  onClose,
  onCreated,
  onSwitch
}: {
  open: boolean;
  onClose: () => void;
  /** Called once the profile exists, so the list can reload. */
  onCreated: () => void;
  onSwitch: (id: string) => void;
}) {
  const [defaults, setDefaults] = useState<NewProfileDefaults | null>(null);
  const [name, setName] = useState('');
  const [fit, setFit] = useState('');
  const [folder, setFolder] = useState('');
  const [excludeMr, setExcludeMr] = useState<boolean>(DEFAULT_PROFILE_RULES.excludeRepairMaintenance);
  const [floorMillions, setFloorMillions] = useState<string>(String(DEFAULT_PROFILE_RULES.minTenderValuePkr / MILLION));
  const [copyFrom, setCopyFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ProfileSummary | null>(null);
  const [backfillAnswer, setBackfillAnswer] = useState<string | null>(null);

  // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
  useEffect(() => {
    if (!open) return;
    void apiJson<NewProfileDefaults>('/api/profiles/new-defaults')
      .then(d => {
        if (!d || !d.rules) return;
        setDefaults(d);
        setExcludeMr(d.rules.excludeRepairMaintenance);
        setFloorMillions(String(d.rules.minTenderValuePkr / MILLION));
      })
      .catch(() => setError('Could not read Profile 1’s rules; the usual ones are filled in.'));
  }, [open]);

  const close = () => {
    setName('');
    setFit('');
    setFolder('');
    setCopyFrom('');
    setError(null);
    setCreated(null);
    setBackfillAnswer(null);
    onClose();
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    const floor = Math.max(0, Number(floorMillions) || 0);
    const body: NewProfileInput = {
      name,
      fit_description: fit,
      opportunities_folder: folder,
      rules: { excludeRepairMaintenance: excludeMr, minTenderValuePkr: Math.round(floor * MILLION) },
      copy_keywords_from: copyFrom || null
    };
    try {
      const res = await apiMutate<{ id: string; profiles: ProfileSummary[] }>('/api/profiles', 'POST', body);
      setCreated(res.profiles.find(p => p.id === res.id) ?? null);
      onCreated();
    } catch (err) {
      setError(asErrorLike(err)?.message || 'Could not add the profile.');
    } finally {
      setBusy(false);
    }
  };

  const step2 = created !== null;
  return (
    <Dialog
      open={open}
      onClose={close}
      size="lg"
      title={step2 ? `${created.name} added` : 'Add profile'}
      subtitle={step2 ? undefined : 'A profile is one line of work with its own keywords, rules and decisions.'}
      footer={
        step2 ? (
          <>
            {backfillAnswer !== null && (
              <Button variant="primary" onClick={() => onSwitch(created.id)}>
                Switch to {created.name}
              </Button>
            )}
            <Button onClick={close}>{backfillAnswer !== null ? 'Stay here' : 'Decide later'}</Button>
          </>
        ) : (
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" disabled={busy || !name.trim()} onClick={() => void submit()}>
              {busy ? 'Adding…' : 'Add profile'}
            </Button>
          </>
        )
      }
    >
      {step2 ? (
        backfillAnswer === null ? (
          <BackfillPanel
            profileId={created.id}
            profileName={created.name}
            onDone={added =>
              setBackfillAnswer(added === null ? 'Old tenders left out for now.' : `${added} old tenders taken up.`)
            }
          />
        ) : (
          <Notice tone="ok">{backfillAnswer} You can change this later in Settings &amp; data → General.</Notice>
        )
      ) : (
        <div className="space-y-3">
          {error && <Notice tone="danger">{error}</Notice>}
          <Field label="Name">
            <input className={FIELD_INPUT_CLASS} value={name} maxLength={60} onChange={e => setName(e.target.value)} />
          </Field>
          <Field
            label="What this profile wants"
            hint="Plain words; the AI fit check judges each tender against this description."
          >
            <textarea className={FIELD_INPUT_CLASS} rows={3} value={fit} onChange={e => setFit(e.target.value)} />
          </Field>
          <Field label="Opportunities folder" hint="Where this profile's bid folders go. Leave empty to set it later.">
            <input className={FIELD_INPUT_CLASS} value={folder} onChange={e => setFolder(e.target.value)} />
          </Field>
          <fieldset className="space-y-2 rounded-lg border border-line p-3">
            <legend className="px-1 text-xs font-semibold text-ink-muted">
              Its own rules (starting from Profile 1)
            </legend>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={excludeMr} onChange={e => setExcludeMr(e.target.checked)} />
              Leave out repair and maintenance (M&amp;R) work
            </label>
            <Field label="Leave out tenders worth up to (PKR million)" hint="0 turns the value rule off.">
              <input
                className={FIELD_INPUT_CLASS}
                type="number"
                min={0}
                value={floorMillions}
                onChange={e => setFloorMillions(e.target.value)}
              />
            </Field>
          </fieldset>
          <Field
            label="Keyword groups"
            hint="Copies start as a separate set you can change; otherwise it starts empty."
          >
            <select className={FIELD_INPUT_CLASS} value={copyFrom} onChange={e => setCopyFrom(e.target.value)}>
              <option value="">Start empty</option>
              {(defaults?.keyword_sources ?? [])
                .filter(s => s.group_count > 0)
                .map(s => (
                  <option key={s.id} value={s.id}>
                    Copy from {s.name} ({s.group_count} groups)
                  </option>
                ))}
            </select>
          </Field>
        </div>
      )}
    </Dialog>
  );
}
