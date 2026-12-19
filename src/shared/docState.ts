/**
 * One clear document state per tender (DR-1). Stored on the tender (`doc_state`) by the fetch paths and
 * shown on the tender page, in portal health and in the Support Desk notice. Pure rules, shared with the client.
 */
export type DocState =
  | 'downloaded'
  | 'no_files_published'
  | 'not_checked'
  | 'needs_sign_in'
  | 'portal_blocked'
  | 'fetching'
  | 'retrying'
  | 'failed';

export const DOC_STATES: readonly DocState[] = [
  'downloaded',
  'no_files_published',
  'not_checked',
  'needs_sign_in',
  'portal_blocked',
  'fetching',
  'retrying',
  'failed'
];

/** Short plain-language names for each state. */
export const DOC_STATE_LABELS: Record<DocState, string> = {
  downloaded: 'Documents downloaded',
  no_files_published: 'Portal published no files',
  not_checked: 'Documents not checked yet',
  needs_sign_in: 'Needs portal sign-in',
  portal_blocked: 'Portal blocked the download',
  fetching: 'Fetching documents',
  retrying: 'Retrying',
  failed: 'Download failed'
};

/** The stored columns, as they sit on a tender. */
export interface TenderDocStateFields {
  /** Absent on a row not yet filled. */
  doc_state?: DocState | null;
  /** Plain sentence: the reason, or what is happening. */
  doc_state_detail?: string | null;
  /** When the state last changed (UTC ISO). */
  doc_state_at?: string | null;
  /** When the next retry runs (UTC ISO), for `retrying`. */
  doc_next_try_at?: string | null;
}

export interface DocStateInput {
  /** Files of the tender's own (the old shared "Tender Notice" link is not one). */
  realFiles: number;
  /** The older stored status: 'none' | 'pending' | 'partial' | 'complete' | 'failed'. */
  docFetchStatus: string | null;
  jobs: { pending: number; processing: number; failed: number };
  /** A queued job has already failed at least once and is waiting for its next try. */
  retriedPending: boolean;
  lastError: string | null;
  /** When the next retry runs (ISO), for a retrying tender. */
  nextTryAt: string | null;
  /** A fetch ran to the end: the portal's detail page was read, or the queued files were all handled. */
  fetchFinished: boolean;
  /** The tender has notice text saved (`extracted_text` is not empty). */
  noticeTextSaved: boolean;
}

export interface DocStateResult {
  state: DocState;
  /** One plain sentence: the reason, or what is happening. */
  detail: string;
  /** Only for `retrying`. */
  nextTryAt: string | null;
}

const SIGN_IN_PATTERN =
  /\b401\b|sign[ -]?in|log[ -]?in|login required|credential|unauthori[sz]ed|registration required/i;
const BLOCKED_PATTERN = /\b403\b|forbidden|access denied|blocked/i;

/** True when an error message says the portal wants a sign-in the app did not have. */
export function looksLikeSignInError(message: string | null | undefined): boolean {
  return Boolean(message && SIGN_IN_PATTERN.test(message));
}

/** True when the portal refused the request (403, forbidden, access denied) without asking for a sign-in. */
export function looksLikePortalBlock(message: string | null | undefined): boolean {
  return Boolean(message && !SIGN_IN_PATTERN.test(message) && BLOCKED_PATTERN.test(message));
}

function cleanError(message: string | null): string {
  const text = (message || '').replace(/\s+/g, ' ').trim();
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

export function deriveDocState(input: DocStateInput): DocStateResult {
  const active = input.jobs.pending + input.jobs.processing;
  const error = cleanError(input.lastError);
  const signIn = looksLikeSignInError(error);
  const blocked = looksLikePortalBlock(error);
  const done = (state: DocState, detail: string, nextTryAt: string | null = null): DocStateResult => ({
    state,
    detail,
    nextTryAt
  });

  if (active > 0) {
    if (!input.retriedPending) return done('fetching', 'The documents are being downloaded.');
    if (signIn) return done('needs_sign_in', error);
    if (blocked) return done('portal_blocked', error);
    return done('retrying', error || 'The last download attempt failed; trying again.', input.nextTryAt);
  }
  if (input.jobs.failed > 0) {
    if (signIn) return done('needs_sign_in', error);
    if (blocked) return done('portal_blocked', error);
    const prefix = input.realFiles > 0 ? 'Some documents did not download. ' : '';
    return done('failed', `${prefix}${error || 'The documents could not be downloaded.'}`.trim());
  }
  if (input.docFetchStatus === 'failed') {
    if (signIn) return done('needs_sign_in', error);
    if (blocked) return done('portal_blocked', error);
    return done('failed', error || 'The documents could not be downloaded.');
  }
  if (input.docFetchStatus === 'partial') {
    return done('failed', `Some documents did not download. ${error}`.trim());
  }
  if (input.realFiles > 0) {
    return done('downloaded', `${input.realFiles} file${input.realFiles === 1 ? '' : 's'} saved.`);
  }
  // "No files" is only said after a fetch that finished and left notice text behind; anything else is
  // not checked yet, which the start-up self-check queues again.
  if (input.fetchFinished && input.noticeTextSaved) {
    return done('no_files_published', 'The portal published no files for this tender; the notice text is saved.');
  }
  return done('not_checked', 'The documents have not been checked yet; the app will check them again.');
}
