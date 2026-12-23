/** Keywords tab: this profile's own exclusion rules (P-4a): M&R works and the value floor. Each profile has its own. */
import { useEffect, useState } from 'react';
import type { ProfileRules } from '../../../shared/profileAdmin';
import { Button, FIELD_INPUT_CLASS, Panel, errorMessageOf } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';

interface RulesResponse {
  rules: ProfileRules;
}

const PKR_MILLION = 1_000_000;

export function ExclusionRulesPanel() {
  const [saved, setSaved] = useState<ProfileRules | null>(null);
  const [repair, setRepair] = useState(true);
  const [floorMillions, setFloorMillions] = useState('25');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    apiJson<RulesResponse>('/api/profile-rules')
      .then(data => {
        if (!live || !data?.rules) return;
        setSaved(data.rules);
        setRepair(data.rules.excludeRepairMaintenance);
        setFloorMillions(String(data.rules.minTenderValuePkr / PKR_MILLION));
      })
      .catch(() => {
        if (live) setMessage('Could not load the exclusion rules.');
      });
    return () => {
      live = false;
    };
  }, []);

  const floor = Number(floorMillions);
  const floorValid = floorMillions.trim() !== '' && Number.isFinite(floor) && floor >= 0 && floor <= 1_000_000;
  const dirty =
    saved !== null &&
    (repair !== saved.excludeRepairMaintenance ||
      (floorValid && Math.round(floor * PKR_MILLION) !== saved.minTenderValuePkr));

  const save = async () => {
    if (!floorValid) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await apiMutate<RulesResponse & { message?: string }>('/api/profile-rules', 'PUT', {
        excludeRepairMaintenance: repair,
        minTenderValuePkr: Math.round(floor * PKR_MILLION)
      });
      setSaved(res.rules);
      setMessage(res.message ?? 'Rules saved.');
    } catch (err) {
      setMessage(`Could not save the rules: ${errorMessageOf(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel testId="exclusion-rules-panel" className="space-y-3 p-4">
      <div>
        <h3 className="text-sm font-semibold text-ink">What this profile leaves out</h3>
        <p className="mt-1 text-xs text-ink-muted">
          Each profile has its own rules. A listing goes to Filtered out only when every profile leaves it out, so
          another profile can still keep it.
        </p>
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
        <input type="checkbox" checked={repair} onChange={e => setRepair(e.target.checked)} />
        Leave out repair and maintenance (M&amp;R) works
      </label>
      <label className="flex flex-wrap items-center gap-2 text-sm text-ink">
        Leave out tenders worth at or below PKR
        <input
          aria-label="Value floor in PKR million"
          inputMode="decimal"
          className={`${FIELD_INPUT_CLASS} w-24`}
          value={floorMillions}
          onChange={e => setFloorMillions(e.target.value)}
        />
        million <span className="text-xs text-ink-muted">(0 turns the value rule off)</span>
      </label>
      {!floorValid && <p className="text-xs text-danger">Enter a number of millions, 0 or more.</p>}
      <div className="flex items-center gap-3">
        <Button variant="primary" disabled={!dirty || !floorValid || saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save rules'}
        </Button>
        {message && (
          <span role="status" className="text-xs text-ink-muted">
            {message}
          </span>
        )}
      </div>
    </Panel>
  );
}
