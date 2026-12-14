import { useId, useState } from 'react';
import { ArrowRight, Check, ExternalLink, FileSearch, Pencil, X } from 'lucide-react';
import {
  describeAlertChange,
  isWritableAlertField,
  type AlertChangeDecision,
  type TenderAlert
} from '../../../shared/alerts';
import { Button, Chip, FIELD_INPUT_CLASS, LinkButton } from '../../ui';
import { resolvePortalLaunchUrl } from '../../utils/portalLinks';
import { formatAlertTime, initialDrafts, toDecisions, type ChangeDraft } from './alertsModel';
import { NoticePicture } from './NoticePicture';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

interface AlertDetailProps {
  alert: TenderAlert;
  busy: boolean;
  onAccept: (alert: TenderAlert, changes: AlertChangeDecision[]) => void;
  onReject: (alert: TenderAlert) => void;
  onOpenTender: (tenderId: string) => void;
}

/** What Accept and Reject will do, in one sentence. */
function decisionHint(alert: TenderAlert): string {
  const deadline = alert.changes.find(c => c.field === 'closing_date');
  if (alert.changes.length === 0) {
    return 'Accept adds the notice to the tender documents and refreshes the summary, fit score, compliance gaps and RFP forms. Reject leaves the tender as it is.';
  }
  if (alert.applied_at_detection && deadline) {
    return `This date is already in the tender. Accept confirms it; Reject puts back ${deadline.old_value ?? 'the previous deadline'}.`;
  }
  const historyOnly = alert.changes.some(c => !isWritableAlertField(c.field));
  return `Accept writes the new value into the tender (Pipeline, Today and reminders follow)${
    historyOnly ? '; bid opening, pre-bid meeting, bid security and other changes are kept in its change history' : ''
  }. Reject leaves the tender as it is.`;
}

/** Right column of the Alerts screen: old → new, the notice picture, and the decision buttons. */
export function AlertDetail({ alert, busy, onAccept, onReject, onOpenTender }: AlertDetailProps) {
  const headingId = useId();
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, ChangeDraft>>(() => initialDrafts(alert.changes));
  const pending = alert.status === 'pending';
  const multi = alert.changes.length > 1;
  const setDraft = (field: string, patch: Partial<ChangeDraft>) =>
    setDrafts(prev => ({ ...prev, [field]: { ...prev[field], ...patch } }));

  return (
    <article aria-labelledby={headingId} className="flex flex-col gap-5" data-testid="alert-detail">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <Chip tone={pending ? 'warn' : alert.status === 'accepted' ? 'ok' : 'neutral'}>
            {describeAlertChange(alert.change_type)}
          </Chip>
          {alert.portal_name && <span>{alert.portal_name}</span>}
          <span>Found {formatAlertTime(alert.detected_at)}</span>
        </div>
        <h2 id={headingId} className="text-lg font-bold leading-snug">
          {alert.tender_title}
        </h2>
      </header>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <section aria-label="What changed" className="flex flex-col gap-3">
          {alert.changes.length === 0 ? (
            <div className="rounded-xl border border-line bg-surface p-4 text-sm">
              <div className={`${SECTION_LABEL_CLASS}`}>Notice</div>
              <p className="mt-1 text-ink">{alert.new_value || 'Corrigendum / addendum published'}</p>
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {alert.changes.map(change => {
                const draft = drafts[change.field] ?? { apply: true, value: '' };
                const inputId = `${headingId}-${change.field}`;
                const decided = !pending && change.applied !== undefined;
                return (
                  <li key={change.field} className="rounded-xl border border-line bg-surface p-4">
                    <div className="flex items-center gap-2">
                      {pending && multi && (
                        <input
                          type="checkbox"
                          checked={draft.apply}
                          onChange={e => setDraft(change.field, { apply: e.target.checked })}
                          aria-label={`Apply ${change.label}`}
                          className="h-4 w-4 accent-[var(--color-accent)]"
                        />
                      )}
                      <span className={`${SECTION_LABEL_CLASS}`}>{change.label}</span>
                      {decided && (
                        <Chip tone={change.applied ? 'ok' : 'neutral'}>
                          {change.applied ? 'Applied' : 'Not applied'}
                        </Chip>
                      )}
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                      <span className="text-ink-muted line-through decoration-1">{change.old_value ?? 'Not set'}</span>
                      <ArrowRight aria-label="changes to" className="h-4 w-4 shrink-0 text-ink-muted" />
                      <span className="font-semibold text-ink">{change.accepted_value ?? change.new_value}</span>
                    </div>
                    {pending && editing && draft.apply && (
                      <div className="mt-3 flex flex-col gap-1">
                        <label htmlFor={inputId} className="text-xs font-semibold text-ink-muted">
                          Correct the new value
                        </label>
                        <input
                          id={inputId}
                          className={FIELD_INPUT_CLASS}
                          placeholder={change.new_value}
                          value={draft.value}
                          onChange={e => setDraft(change.field, { value: e.target.value })}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {pending ? (
            <p className="text-body-sm text-ink-muted">{decisionHint(alert)}</p>
          ) : (
            <p className="rounded-lg bg-surface-2 px-3 py-2 text-body-sm text-ink" data-testid="alert-decision-note">
              {alert.decision_note ?? (alert.status === 'accepted' ? 'Accepted by you.' : 'Rejected by you.')}{' '}
              <span className="text-ink-muted">{formatAlertTime(alert.decided_at)}</span>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {pending && (
              <>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => onAccept(alert, toDecisions(alert.changes, drafts))}
                >
                  <Check aria-hidden="true" className="h-4 w-4" />
                  {editing ? 'Save and accept' : 'Accept'}
                </Button>
                {alert.changes.length > 0 && (
                  <Button disabled={busy} onClick={() => setEditing(e => !e)} aria-pressed={editing}>
                    <Pencil aria-hidden="true" className="h-4 w-4" />
                    {editing ? 'Stop editing' : 'Edit'}
                  </Button>
                )}
                <Button variant="danger" disabled={busy} onClick={() => onReject(alert)}>
                  <X aria-hidden="true" className="h-4 w-4" />
                  Reject
                </Button>
              </>
            )}
            {alert.direct_url && (
              <LinkButton
                variant="ghost"
                href={resolvePortalLaunchUrl(alert.direct_url)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink className="h-4 w-4" />
                Open on portal
              </LinkButton>
            )}
            <Button variant="ghost" onClick={() => onOpenTender(alert.tender_id)}>
              <FileSearch aria-hidden="true" className="h-4 w-4" />
              Open tender
            </Button>
          </div>
        </section>

        <section aria-label="Notice">
          <NoticePicture
            tenderId={alert.tender_id}
            files={alert.notice_files}
            portalUrl={alert.direct_url}
            screenshotUrl={alert.screenshot_url}
          />
        </section>
      </div>
    </article>
  );
}
