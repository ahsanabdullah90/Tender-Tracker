import { Trash2, UserCheck, FileText } from 'lucide-react';
import {
  COVERAGE_STATUSES,
  COVERAGE_STATUS_LABELS,
  REQUIREMENT_CATEGORY_LABELS,
  type CoverageStatus,
  type MatrixRow,
  type ScoringKind
} from '../../../../shared/requirementTypes';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../../ui';
import { CriterionScoring, type ScoreRulesChange } from './CriterionScoring';

const STATUS_TONE: Record<CoverageStatus, 'ok' | 'warn' | 'danger'> = {
  covered: 'ok',
  partial: 'warn',
  missing: 'danger'
};

interface MatrixRowItemProps {
  row: MatrixRow;
  index: number;
  disabled: boolean;
  onStatus: (id: string, status: CoverageStatus | null) => void;
  onNote: (id: string, note: string) => void;
  onScoring: (id: string, scoring: ScoringKind | null) => void;
  onRules: (id: string, change: ScoreRulesChange) => void;
  onRemove: (id: string) => void;
}

/** One requirement of the compliance matrix: what the RFP asks, its status, and what answers it. */
export function MatrixRowItem({
  row,
  index,
  disabled,
  onStatus,
  onNote,
  onScoring,
  onRules,
  onRemove
}: MatrixRowItemProps) {
  const n = index + 1;
  return (
    <li className="space-y-1.5 px-3 py-2" data-testid="matrix-row">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-[16rem] flex-1 space-y-0.5">
          <p className="font-medium text-ink">{row.text}</p>
          <p className="flex flex-wrap items-center gap-1.5 text-2xs text-ink-muted">
            <Chip>{REQUIREMENT_CATEGORY_LABELS[row.category]}</Chip>
            {row.kind === 'criterion' && (
              <Chip tone="accent">{row.points != null ? `${row.points} marks` : 'Criterion'}</Chip>
            )}
            {!row.mandatory && <Chip>Optional</Chip>}
            {row.from_earlier && (
              <Chip
                tone="warn"
                title="The latest reading of the RFP did not list this line again. Your status or note is kept."
              >
                From the earlier reading
              </Chip>
            )}
            {row.source ? <span>RFP: {row.source}</span> : <span>Added by you</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip tone={STATUS_TONE[row.status]}>{COVERAGE_STATUS_LABELS[row.status]}</Chip>
          <select
            aria-label={`Status of line ${n}`}
            className={`${FIELD_INPUT_CLASS} w-auto`}
            value={row.status_override ?? 'auto'}
            disabled={disabled}
            onChange={e => onStatus(row.id, COVERAGE_STATUSES.find(s => s === e.target.value) ?? null)}
          >
            <option value="auto">Computed: {COVERAGE_STATUS_LABELS[row.auto_status]}</option>
            {COVERAGE_STATUSES.map(s => (
              <option key={s} value={s}>
                Set by you: {COVERAGE_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          <Button size="sm" aria-label={`Delete line ${n}`} disabled={disabled} onClick={() => onRemove(row.id)}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-ink-muted">
        <span className="inline-flex items-center gap-1">
          <FileText aria-hidden="true" className="h-3 w-3" />
          {row.section ? `Answered in: ${row.section}` : 'No proposal section answers this yet'}
        </span>
        {row.evidence.length > 0 && (
          <span className="inline-flex flex-wrap items-center gap-1">
            <UserCheck aria-hidden="true" className="h-3 w-3" />
            Evidence: {row.evidence.map(e => e.label).join(' · ')}
          </span>
        )}
      </div>
      {row.kind === 'criterion' && (
        <CriterionScoring row={row} number={n} disabled={disabled} onScoring={onScoring} onRules={onRules} />
      )}
      <input
        aria-label={`Note for line ${n}`}
        className={`${FIELD_INPUT_CLASS} text-2xs`}
        placeholder="Note (optional)"
        defaultValue={row.note}
        disabled={disabled}
        onBlur={e => {
          if (e.target.value !== row.note) onNote(row.id, e.target.value);
        }}
      />
    </li>
  );
}
