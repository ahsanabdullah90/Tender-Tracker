/** How a marking criterion is scored (EX-1a): counted or judged, and the RFP's bands, editable by hand. */
import { formatBandLines } from '../../../../shared/bandLines';
import { FACT_UNITS, type FactUnit } from '../../../../shared/factTypes';
import { SCORING_KINDS, SCORING_LABELS, type MatrixRow, type ScoringKind } from '../../../../shared/requirementTypes';
import { FIELD_INPUT_CLASS } from '../../../ui';

export interface ScoreRulesChange {
  band_lines?: string;
  score_unit?: FactUnit | null;
}

interface CriterionScoringProps {
  row: MatrixRow;
  number: number;
  disabled: boolean;
  onScoring: (id: string, scoring: ScoringKind | null) => void;
  onRules: (id: string, change: ScoreRulesChange) => void;
}

export function CriterionScoring({ row, number, disabled, onScoring, onRules }: CriterionScoringProps) {
  const lines = formatBandLines(row);
  const rules = row.bands.length + (row.per_item_marks != null ? 1 : 0);
  return (
    <details className="text-2xs text-ink-muted">
      <summary className="cursor-pointer">
        Scoring: {row.scoring ? SCORING_LABELS[row.scoring] : 'Not set'}
        {rules > 0 ? `, ${rules} marking line${rules === 1 ? '' : 's'}` : ''}
        {row.bands_unread.length > 0 ? ', could not read the bands' : ''}
        {row.scoring_by_hand ? ' (typed by you)' : ''}
      </summary>
      {!row.scoring && row.source && (
        <p className="mt-1">
          Lines read before this feature have no bands: press Read the RFP again (it costs a Claude call) or type them.
        </p>
      )}
      {row.bands_unread.length > 0 && (
        <p className="mt-1 text-danger">Could not read these bands; type them below: {row.bands_unread.join(' · ')}</p>
      )}
      <div className="mt-1 flex flex-wrap items-start gap-3">
        <label>
          Counted from facts, or judged on the writing
          <select
            aria-label={`Scoring of line ${number}`}
            className={`${FIELD_INPUT_CLASS} block w-auto`}
            value={row.scoring ?? ''}
            disabled={disabled}
            onChange={e => onScoring(row.id, SCORING_KINDS.find(s => s === e.target.value) ?? null)}
          >
            <option value="">Not set</option>
            {SCORING_KINDS.map(s => (
              <option key={s} value={s}>
                {SCORING_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label>
          What the bands count
          <select
            aria-label={`Unit of line ${number}`}
            className={`${FIELD_INPUT_CLASS} block w-auto`}
            value={row.score_unit ?? ''}
            disabled={disabled}
            onChange={e => onRules(row.id, { score_unit: FACT_UNITS.find(u => u === e.target.value) ?? null })}
          >
            <option value="">Not set</option>
            {FACT_UNITS.filter(u => u !== 'none').map(u => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-[14rem] flex-1">
          Marking bands, one per line (such as 5-10 = 3, 10+ = 5, or 2 per contract, up to 10)
          <textarea
            key={lines}
            aria-label={`Bands of line ${number}`}
            className={`${FIELD_INPUT_CLASS} block font-mono`}
            rows={Math.max(2, rules + 1)}
            defaultValue={lines}
            disabled={disabled}
            onBlur={e => {
              if (e.target.value.trim() !== lines) onRules(row.id, { band_lines: e.target.value });
            }}
          />
        </label>
      </div>
    </details>
  );
}
