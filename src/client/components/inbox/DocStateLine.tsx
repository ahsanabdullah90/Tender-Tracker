import { Info, TriangleAlert } from 'lucide-react';
import { DOC_STATE_LABELS } from '../../../shared/docState';
import type { Tender } from '../../../shared/types';
import { formatDateTime } from '../../utils/format';

/**
 * One line for the stored document state (DR-1) on the tender page. Downloaded, fetching and failed need no extra
 * line here: the header already shows progress and the retry hint.
 */
export function DocStateLine({ tender }: { tender: Tender }) {
  const state = tender.doc_state;
  if (
    state !== 'no_files_published' &&
    state !== 'not_checked' &&
    state !== 'needs_sign_in' &&
    state !== 'portal_blocked' &&
    state !== 'retrying'
  ) {
    return null;
  }
  const warn = state === 'needs_sign_in' || state === 'portal_blocked' || state === 'retrying';
  const Icon = warn ? TriangleAlert : Info;
  const next = state === 'retrying' ? formatDateTime(tender.doc_next_try_at) : '';
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs ${warn ? 'font-medium text-warn' : 'text-ink-muted'}`}
      data-testid="doc-state-line"
      title={tender.doc_state_detail ?? undefined}
    >
      <Icon aria-hidden="true" className="h-3.5 w-3.5" /> {DOC_STATE_LABELS[state]}
      {next ? `: next try ${next}` : ''}
    </span>
  );
}
