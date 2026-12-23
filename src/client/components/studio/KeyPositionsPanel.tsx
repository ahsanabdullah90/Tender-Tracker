import { Plus, Sparkles, Trash2, UserCheck } from 'lucide-react';
import {
  DEGREE_LEVELS,
  DEGREE_LEVEL_LABELS,
  type KeyPosition,
  type PositionMatch
} from '../../../shared/personnelTypes';
import { Button, Chip, FIELD_INPUT_CLASS, Panel } from '../../ui';
import { useKeyPositions } from './useKeyPositions';

function MatchLine({ match }: { match: PositionMatch | undefined }) {
  if (!match) return null;
  const a = match.assigned;
  if (!a) {
    return (
      <p className="text-2xs font-medium text-danger">Gap: {match.gaps[0] ?? 'Nobody confirmed fits this position'}</p>
    );
  }
  return (
    <div className="space-y-0.5 text-2xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <UserCheck aria-hidden="true" className="h-3 w-3 text-accent" />
        <span className="font-semibold text-ink">{a.full_name}</span>
        <Chip tone={a.fully_meets ? 'ok' : 'warn'}>{a.fully_meets ? 'Meets the minimums' : 'Check'}</Chip>
      </div>
      {a.reasons.length > 0 && <p className="text-ink-muted">{a.reasons.join(' · ')}</p>}
      {a.flags.length > 0 && <p className="font-medium text-warn">{a.flags.join(' · ')}</p>}
    </div>
  );
}

/**
 * Key positions the RFP asks for and the confirmed Vault people who fit them (V2). The positions can be read from
 * the RFP by the firm-private AI or typed by hand; every minimum shown is the operator's to correct.
 */
export function KeyPositionsPanel({ tenderId }: { tenderId: string }) {
  const { positions, source, match, busy, error, dirty, edit, save, readFromRfp } = useKeyPositions(tenderId);
  const patch = (idx: number, change: Partial<KeyPosition>) =>
    edit(positions.map((p, i) => (i === idx ? { ...p, ...change } : p)));
  const add = () =>
    edit([
      ...positions,
      {
        id: `pos-${Date.now().toString(36)}`,
        title: '',
        min_years: null,
        min_degree: null,
        field: '',
        similar_roles: []
      }
    ]);
  const byId = new Map((match?.matches ?? []).map(m => [m.position.id, m]));

  return (
    <Panel className="space-y-2.5 p-3 text-xs" data-testid="key-positions-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold text-ink">Key positions and team match</h3>
          {positions.length > 0 && <Chip>{source === 'ai' ? 'Read from the RFP' : 'Entered by hand'}</Chip>}
          {match && positions.length > 0 && !dirty && (
            <Chip tone={match.gap_count === 0 ? 'ok' : 'warn'}>
              {match.gap_count === 0 ? 'No gaps' : `${match.gap_count} gap${match.gap_count === 1 ? '' : 's'}`}
            </Chip>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" onClick={() => void readFromRfp()} disabled={busy !== null}>
            <Sparkles className="h-3.5 w-3.5" />
            {busy === 'read' ? 'Reading…' : 'Read from RFP'}
          </Button>
          <Button size="sm" onClick={add}>
            <Plus className="h-3.5 w-3.5" />
            Add position
          </Button>
          <Button size="sm" variant="primary" onClick={() => void save()} disabled={!dirty || busy !== null}>
            Save positions
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded bg-danger-soft px-2.5 py-1.5 font-medium text-danger">
          {error}
        </div>
      )}

      {positions.length === 0 ? (
        <p className="text-ink-muted">
          No key positions yet. Use Read from RFP, or add them by hand, to see which of your confirmed people fit.
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {positions.map((p, i) => (
            <li key={p.id} className="space-y-1.5 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={`Position ${i + 1} title`}
                  className={`${FIELD_INPUT_CLASS} min-w-[14rem] flex-1`}
                  placeholder="Position, e.g. Team Leader"
                  value={p.title}
                  onChange={e => patch(i, { title: e.target.value })}
                />
                <input
                  type="number"
                  min={0}
                  max={60}
                  aria-label={`Position ${i + 1} minimum years`}
                  className={`${FIELD_INPUT_CLASS} w-24`}
                  placeholder="Min years"
                  value={p.min_years ?? ''}
                  onChange={e => patch(i, { min_years: e.target.value === '' ? null : Number(e.target.value) })}
                />
                <select
                  aria-label={`Position ${i + 1} minimum degree`}
                  className={`${FIELD_INPUT_CLASS} w-auto`}
                  value={p.min_degree ?? ''}
                  onChange={e => patch(i, { min_degree: DEGREE_LEVELS.find(l => l === e.target.value) ?? null })}
                >
                  <option value="">No degree stated</option>
                  {DEGREE_LEVELS.filter(l => l !== 'none').map(l => (
                    <option key={l} value={l}>
                      {DEGREE_LEVEL_LABELS[l]} or higher
                    </option>
                  ))}
                </select>
                <input
                  aria-label={`Position ${i + 1} similar roles`}
                  className={`${FIELD_INPUT_CLASS} min-w-[12rem] flex-1`}
                  placeholder="Similar titles, comma separated"
                  value={p.similar_roles.join(', ')}
                  onChange={e =>
                    patch(i, {
                      similar_roles: e.target.value
                        .split(',')
                        .map(s => s.trim())
                        .filter(Boolean)
                    })
                  }
                />
                <Button
                  size="sm"
                  aria-label={`Remove position ${i + 1}`}
                  onClick={() => edit(positions.filter((_, k) => k !== i))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              {!dirty && <MatchLine match={byId.get(p.id)} />}
            </li>
          ))}
        </ul>
      )}
      {dirty && <p className="text-2xs text-ink-muted">Save the positions to refresh the team match.</p>}
    </Panel>
  );
}
