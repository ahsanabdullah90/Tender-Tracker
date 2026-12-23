import type { RfpPrescribedForm } from '../../../shared/types';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';

/** The RFP's prescribed forms with a status menu each (moved out of ProposalStudioSection to keep it small, S1-8). */
export function RfpFormsList({
  forms,
  onStatusChange
}: {
  forms: RfpPrescribedForm[];
  onStatusChange: (form: RfpPrescribedForm, status: string) => void;
}) {
  if (forms.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-semibold text-ink">RFP Prescribed Forms ({forms.length})</div>
      <div className="divide-y divide-line rounded-lg border border-line bg-surface">
        {forms.map(form => (
          <div key={form.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
            <div>
              <span className="font-mono font-bold">{form.form_code}</span> · {form.title} <Chip>{form.fidelity}</Chip>{' '}
              <span className="text-ink-muted">({form.page_range})</span>
            </div>
            <select
              value={form.status}
              aria-label={`Status for ${form.form_code}`}
              onChange={e => onStatusChange(form, e.target.value)}
              className="h-7 rounded border border-line bg-surface px-2 text-xs"
            >
              <option value="include">Include</option>
              <option value="skip">Skip</option>
              <option value="manual">Attach manually</option>
            </select>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Outline-first custom document: a title, a topic and a button that drafts the outline. */
export function CustomDocBuilder({
  title,
  topic,
  disabled,
  onTitleChange,
  onTopicChange,
  onDraftOutline
}: {
  title: string;
  topic: string;
  disabled: boolean;
  onTitleChange: (value: string) => void;
  onTopicChange: (value: string) => void;
  onDraftOutline: () => void;
}) {
  return (
    <div className="grid gap-2 rounded-lg border border-line bg-surface p-3 sm:grid-cols-3">
      <input
        value={title}
        onChange={e => onTitleChange(e.target.value)}
        placeholder="Custom doc title (e.g. Post-Bid Clarification)"
        className={FIELD_INPUT_CLASS}
      />
      <input
        value={topic}
        onChange={e => onTopicChange(e.target.value)}
        placeholder="Topic / instructions"
        className={FIELD_INPUT_CLASS}
      />
      <Button
        size="sm"
        variant="primary"
        disabled={disabled || !title.trim() || !topic.trim()}
        onClick={onDraftOutline}
      >
        Draft outline first
      </Button>
    </div>
  );
}
