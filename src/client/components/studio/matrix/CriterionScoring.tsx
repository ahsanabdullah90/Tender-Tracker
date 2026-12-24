/** How a marking criterion is scored (EX-1a): counted or judged, and the RFP's bands, editable by hand. */
import { SCORING_KINDS, SCORING_LABELS, type MatrixRow, type ScoringKind } from '../../../../shared/requirementTypes';
import { FIELD_INPUT_CLASS } from '../../../ui';
import { formatBandLines } from '../../../../shared/bandLines';

interface CriterionScoringProps {
  row: MatrixRow;
  number: number;
  disabled: boolean;
  onScoring: (id: string, scoring: ScoringKind | null) => void;
  onBands: (id: string, lines: string) => void;
}

export function CriterionScoring({ row, number, disabled, onScoring, onBands }: CriterionScoringProps) {
  const lines = formatBandLines(row.bands);
  return (
    <details className="text-2xs text-ink-muted">
      <summary className="cursor-pointer">
        Scoring: {row.scoring ? SCORING_LABELS[row.scoring] : 'Not set'}
        {row.bands.length > 0 ? `, ${row.bands.length} band${row.bands.length === 1 ? '' : 's'}` : ''}
      </summary>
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
        <label className="min-w-[14rem] flex-1">
          Marking bands, one per line (for example 5-10 = 3, 10+ = 5)
          <textarea
            key={lines}
            aria-label={`Bands of line ${number}`}
            className={`${FIELD_INPUT_CLASS} block font-mono`}
            rows={Math.max(2, row.bands.length + 1)}
            defaultValue={lines}
            disabled={disabled}
            onBlur={e => {
              if (e.target.value.trim() !== lines) onBands(row.id, e.target.value);
            }}
          />
        </label>
      </div>
    </details>
  );
}
