import type { HealthPortalRow } from '../../../shared/healthReport';
import { Chip, Panel } from '../../ui';
import { formatDateTime } from '../../utils/format';
import { HealthLayoutActions } from './HealthLayoutActions';
import { HEALTH_TONES } from './healthTone';

/** SQLite timestamps carry no zone and are UTC. */
function asIso(value: string | null): string | null {
  return value && !value.includes('T') ? `${value.replace(' ', 'T')}Z` : value;
}

/** Every tracked portal, the ones that need attention first. */
export function HealthPortalsTable({ portals, onChanged }: { portals: HealthPortalRow[]; onChanged: () => unknown }) {
  if (!portals.length) return null;
  return (
    <Panel className="p-4">
      <h2 className="mb-3 text-sm font-semibold text-ink">Portals</h2>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-ink-muted">
          <tr>
            <th scope="col" className="pb-2 pr-3 font-semibold">
              Portal
            </th>
            <th scope="col" className="pb-2 pr-3 font-semibold">
              Status
            </th>
            <th scope="col" className="pb-2 pr-3 font-semibold">
              Last good scan
            </th>
            <th scope="col" className="pb-2 font-semibold">
              Detail
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {portals.map(p => (
            <tr key={p.id}>
              <th scope="row" className="py-2 pr-3 font-medium text-ink">
                {p.name}
              </th>
              <td className="py-2 pr-3">
                <Chip tone={HEALTH_TONES[p.tone].chip}>{p.label}</Chip>
              </td>
              <td className="whitespace-nowrap py-2 pr-3 text-ink-muted">
                {formatDateTime(asIso(p.lastGoodScanAt), 'Not yet')}
              </td>
              <td className="py-2 text-ink-muted">
                {p.line}
                {p.layoutAlarm && <HealthLayoutActions portal={p} onAccepted={onChanged} />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}
