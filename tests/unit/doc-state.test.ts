import { describe, expect, it } from 'vitest';
import {
  deriveDocState,
  looksLikePortalBlock,
  looksLikeSignInError,
  type DocStateInput
} from '../../src/shared/docState.js';
import { DETAIL_JOB_LABELS } from '../../src/server/db/repositories/docStateRepo.js';
import { DETAIL_DISCOVER_LABEL, DETAIL_REFRESH_LABEL } from '../../src/server/db/index.js';

const base: DocStateInput = {
  realFiles: 0,
  docFetchStatus: 'none',
  jobs: { pending: 0, processing: 0, failed: 0 },
  retriedPending: false,
  lastError: null,
  nextTryAt: null,
  fetchFinished: false,
  noticeTextSaved: false
};
const failedJob = { pending: 0, processing: 0, failed: 1 };
const queuedJob = { pending: 1, processing: 0, failed: 0 };

describe('document state rules (DR-1)', () => {
  it('keeps the detail job labels in step with the ingest queue', () => {
    expect([...DETAIL_JOB_LABELS]).toEqual([DETAIL_DISCOVER_LABEL, DETAIL_REFRESH_LABEL]);
  });

  it('is downloaded when files are saved and nothing failed', () => {
    const r = deriveDocState({ ...base, realFiles: 2, docFetchStatus: 'complete' });
    expect(r.state).toBe('downloaded');
    expect(r.detail).toBe('2 files saved.');
    expect(deriveDocState({ ...base, realFiles: 1, docFetchStatus: 'complete' }).detail).toBe('1 file saved.');
  });

  it('says the portal published no files only after a finished fetch that saved the notice text', () => {
    const r = deriveDocState({ ...base, fetchFinished: true, noticeTextSaved: true });
    expect(r.state).toBe('no_files_published');
    expect(r.detail).toContain('notice text is saved');
  });

  it('is not checked yet when nothing was fetched, or the fetch left no notice text', () => {
    // An EPADS tender that was never queued.
    expect(deriveDocState(base).state).toBe('not_checked');
    // A BPPRA tender fetched before the notice-text fix: the fetch ran but saved no text.
    expect(deriveDocState({ ...base, fetchFinished: true, noticeTextSaved: false }).state).toBe('not_checked');
    // Text from the listing alone is not a finished fetch.
    expect(deriveDocState({ ...base, fetchFinished: false, noticeTextSaved: true }).state).toBe('not_checked');
    expect(deriveDocState(base).detail).not.toContain('notice text is saved');
  });

  it('is fetching on the first try and retrying (with the next try time) after a failure', () => {
    expect(deriveDocState({ ...base, jobs: queuedJob }).state).toBe('fetching');
    const retry = deriveDocState({
      ...base,
      jobs: queuedJob,
      retriedPending: true,
      lastError: 'HTTP 503 from portal',
      nextTryAt: '2026-12-20T10:00:00.000Z'
    });
    expect(retry).toMatchObject({
      state: 'retrying',
      detail: 'HTTP 503 from portal',
      nextTryAt: '2026-12-20T10:00:00.000Z'
    });
  });

  it('is failed with the reason once every try is used, and notes when some files did arrive', () => {
    expect(deriveDocState({ ...base, jobs: failedJob, lastError: 'HTTP 404' })).toMatchObject({
      state: 'failed',
      detail: 'HTTP 404'
    });
    expect(deriveDocState({ ...base, realFiles: 1, jobs: failedJob, lastError: 'timeout' }).detail).toBe(
      'Some documents did not download. timeout'
    );
    expect(deriveDocState({ ...base, docFetchStatus: 'failed' }).state).toBe('failed');
    expect(deriveDocState({ ...base, realFiles: 1, docFetchStatus: 'partial' }).state).toBe('failed');
  });

  it('needs sign-in only when the portal asks for one, and is blocked on 403, forbidden or access denied', () => {
    expect(looksLikeSignInError('HTTP 401 unauthorized')).toBe(true);
    expect(looksLikeSignInError('Please log in to download')).toBe(true);
    expect(looksLikeSignInError('HTTP 403 Forbidden')).toBe(false);
    expect(looksLikeSignInError('HTTP 503')).toBe(false);
    expect(looksLikeSignInError(null)).toBe(false);
    expect(looksLikePortalBlock('HTTP 403 Forbidden')).toBe(true);
    expect(looksLikePortalBlock('Access denied')).toBe(true);
    expect(looksLikePortalBlock('HTTP 403: sign in required')).toBe(false);

    expect(deriveDocState({ ...base, jobs: failedJob, lastError: 'HTTP 401 unauthorized' }).state).toBe(
      'needs_sign_in'
    );
    expect(deriveDocState({ ...base, jobs: failedJob, lastError: 'HTTP 403 Forbidden' }).state).toBe('portal_blocked');
    expect(deriveDocState({ ...base, jobs: queuedJob, retriedPending: true, lastError: 'HTTP 403' }).state).toBe(
      'portal_blocked'
    );
    expect(deriveDocState({ ...base, jobs: queuedJob, retriedPending: true, lastError: 'Login required' }).state).toBe(
      'needs_sign_in'
    );
  });

  it('keeps long errors to one short sentence', () => {
    const r = deriveDocState({ ...base, jobs: failedJob, lastError: 'x'.repeat(500) });
    expect(r.detail.length).toBeLessThanOrEqual(240);
  });
});
