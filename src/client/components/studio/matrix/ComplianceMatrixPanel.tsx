import { useState } from 'react';
import { ChevronDown, ChevronRight, Download, Plus, Sparkles } from 'lucide-react';
import {
  REQUIREMENT_CATEGORIES,
  REQUIREMENT_CATEGORY_LABELS,
  type RequirementCategory
} from '../../../../shared/requirementTypes';
import { Button, Chip, FIELD_INPUT_CLASS, Panel } from '../../../ui';
import { MatrixRowItem } from './MatrixRowItem';
import { useComplianceMatrix } from './useComplianceMatrix';

/**
 * What the RFP asks for and how well the draft proposal and the Vault answer it (S1). Claude reads the RFP once and
 * saves the lines; coverage is worked out on this PC, and every status can be set by hand. Exports to Excel.
 */
export function ComplianceMatrixPanel({ tenderId }: { tenderId: string }) {
  const {
    matrix,
    busy,
    error,
    notice,
    readFromRfp,
    setStatus,
    setNote,
    setScoring,
    setRules,
    remove,
    add,
    exportExcel
  } = useComplianceMatrix(tenderId);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [category, setCategory] = useState<RequirementCategory>('other');

  const rows = matrix?.rows ?? [];
  const summary = matrix?.summary;
  const disabled = busy !== null;

  const submitAdd = async () => {
    if (!text.trim()) return;
    await add(text.trim(), category);
    setText('');
    setAdding(false);
    setOpen(true);
  };

  return (
    <Panel className="space-y-2.5 p-3 text-xs" data-testid="compliance-matrix-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="flex items-center gap-1 text-sm font-bold text-ink"
            aria-expanded={open}
            onClick={() => setOpen(o => !o)}
          >
            {open ? (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            )}
            Compliance matrix
          </button>
          {summary && summary.total > 0 && (
            <>
              <Chip tone="ok">{summary.covered} covered</Chip>
              <Chip tone="warn">{summary.partial} partial</Chip>
              <Chip tone={summary.missing > 0 ? 'danger' : 'neutral'}>{summary.missing} missing</Chip>
            </>
          )}
          {matrix && summary && summary.total > 0 && !matrix.has_draft && <Chip>No draft yet: Vault only</Chip>}
          {matrix?.reading && (
            <Chip
              tone={matrix.reading.complete ? 'neutral' : 'warn'}
              title="Only the pages that talk about requirements are sent to Claude."
            >
              Read {matrix.reading.pages_read} of {matrix.reading.pages_total} pages
            </Chip>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" onClick={() => void readFromRfp(rows.length > 0)} disabled={disabled}>
            <Sparkles className="h-3.5 w-3.5" />
            {busy === 'read' ? 'Reading…' : rows.length > 0 ? 'Read the RFP again' : 'Read requirements from RFP'}
          </Button>
          <Button size="sm" onClick={() => setAdding(a => !a)} disabled={disabled}>
            <Plus className="h-3.5 w-3.5" />
            Add line
          </Button>
          <Button size="sm" onClick={() => void exportExcel()} disabled={disabled || rows.length === 0}>
            <Download className="h-3.5 w-3.5" />
            {busy === 'export' ? 'Exporting…' : 'Export to Excel'}
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded bg-danger-soft px-2.5 py-1.5 font-medium text-danger">
          {error}
        </div>
      )}
      {matrix?.reading && !matrix.reading.complete && (
        <div role="alert" className="rounded bg-warn-soft px-2.5 py-1.5 font-medium text-warn">
          Only {matrix.reading.parts_read} of {matrix.reading.parts_total} parts of the RFP were read, so some
          requirements may be missing. Use Read the RFP again to finish.
        </div>
      )}
      {notice && <p className="rounded bg-ok-soft px-2.5 py-1.5 font-medium text-ok">{notice}</p>}

      {adding && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label="New requirement"
            className={`${FIELD_INPUT_CLASS} min-w-[18rem] flex-1`}
            placeholder="A requirement the RFP asks for"
            value={text}
            onChange={e => setText(e.target.value)}
          />
          <select
            aria-label="New requirement category"
            className={`${FIELD_INPUT_CLASS} w-auto`}
            value={category}
            onChange={e => setCategory(REQUIREMENT_CATEGORIES.find(c => c === e.target.value) ?? 'other')}
          >
            {REQUIREMENT_CATEGORIES.map(c => (
              <option key={c} value={c}>
                {REQUIREMENT_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
          <Button size="sm" variant="primary" onClick={() => void submitAdd()} disabled={disabled || !text.trim()}>
            Add
          </Button>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="text-ink-muted">
          No requirements yet. Use Read requirements from RFP to list every requirement and evaluation criterion with
          its page, or add lines by hand.
        </p>
      ) : (
        open && (
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
            {rows.map((row, i) => (
              <MatrixRowItem
                key={row.id}
                row={row}
                index={i}
                disabled={disabled}
                onStatus={(id, status) => void setStatus(id, status)}
                onNote={(id, note) => void setNote(id, note)}
                onScoring={(id, scoring) => void setScoring(id, scoring)}
                onRules={(id, change) => void setRules(id, change)}
                onRemove={id => void remove(id)}
              />
            ))}
          </ul>
        )
      )}
      {rows.length > 0 && !open && (
        <p className="text-2xs text-ink-muted">
          {rows.length} lines read from the RFP. Open the matrix to review them.
        </p>
      )}
    </Panel>
  );
}
