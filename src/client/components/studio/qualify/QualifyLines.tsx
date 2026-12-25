/** One pass-or-fail condition or marking criterion on the qualify page (EX-1b), with the records behind it. */
import {
  CONDITION_LABELS,
  type ConditionResult,
  type QualifyClaim,
  type QualifyCondition,
  type QualifyCriterion
} from '../../../../shared/qualify';
import { Chip } from '../../../ui';

const RESULT_TONES: Record<ConditionResult, 'ok' | 'warn' | 'danger' | 'neutral'> = {
  pass: 'ok',
  claimed: 'warn',
  fail: 'danger',
  check: 'neutral'
};

function testText(ok: boolean | null): string {
  return ok === null ? 'not recorded' : ok ? 'yes' : 'no';
}

function Claims({ claims }: { claims: QualifyClaim[] }) {
  if (claims.length === 0) return null;
  return (
    <details className="text-2xs text-ink-muted">
      <summary className="cursor-pointer">
        {claims.length} record{claims.length === 1 ? '' : 's'} behind this
      </summary>
      <ul className="mt-1 space-y-1 pl-3">
        {claims.map((claim, i) => (
          <li key={`${claim.company}-${claim.label}-${i}`}>
            <span className="font-semibold text-ink">{claim.label}</span>: {claim.value} ({claim.company}).{' '}
            {claim.proof ? `Proof: ${claim.proof}${claim.page ? `, page ${claim.page}` : ''}.` : 'No proof on file.'}{' '}
            {claim.counts_strict ? 'Counted.' : claim.counts_accepted ? 'Counts only if accepted.' : 'Not counted.'}
            {claim.tests.length > 0 && (
              <span className="block">{claim.tests.map(t => `${t.name}: ${testText(t.ok)}`).join(' · ')}</span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ConditionLine({ line }: { line: QualifyCondition }) {
  return (
    <li className="space-y-1 p-2.5">
      <div className="flex flex-wrap items-start gap-2">
        <Chip tone={RESULT_TONES[line.result]}>{CONDITION_LABELS[line.result]}</Chip>
        <p className="min-w-[14rem] flex-1 text-ink">
          {line.text} {line.source && <span className="text-2xs text-ink-muted">({line.source})</span>}
        </p>
      </div>
      <p className="text-2xs text-ink-muted">{line.note}</p>
      <Claims claims={line.claims} />
    </li>
  );
}

function scoreText(line: QualifyCriterion): string {
  const max = line.max ?? '?';
  if (line.scoring === 'judged') return `Judged: up to ${max} marks`;
  if (line.scoring === null) return `Up to ${max} marks, counted or judged not set`;
  if (line.strict === null) return `Counted: up to ${max} marks, not worked out`;
  return `Proven ${line.strict} of ${max} · if accepted ${line.accepted}`;
}

export function CriterionLine({ line }: { line: QualifyCriterion }) {
  return (
    <li className="space-y-1 p-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-[14rem] flex-1 text-ink">
          {line.text} {line.source && <span className="text-2xs text-ink-muted">({line.source})</span>}
        </p>
        <span className="font-semibold text-ink">{scoreText(line)}</span>
      </div>
      {line.strict_band && (
        <p className="text-2xs text-ink-muted">
          Proven: {line.strict_band}. If accepted: {line.accepted_band}.{line.next ? ` Next: ${line.next}.` : ''}
        </p>
      )}
      {line.flags.length > 0 && <p className="text-2xs text-warn">{line.flags.join(' ')}</p>}
      <Claims claims={line.claims} />
    </li>
  );
}
