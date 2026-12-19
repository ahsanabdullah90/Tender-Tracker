import { describe, expect, it } from 'vitest';
import { deriveDocState, looksLikeSignInError, type DocStateInput } from '../../src/shared/docState.js';

const base: DocStateInput = {
  realFiles: 0,
  docFetchStatus: 'none',
  jobs: { pending: 0, processing: 0, failed: 0 },
  retriedPending: false,
  lastError: null,
  nextTryAt: null
};

describe('document state rules (DR-1)', () => {
  it('is downloaded when files are saved and nothing failed', () => {
    const r = deriveDocState({ ...base, realFiles: 2, docFetchStatus: 'complete' });
    expect(r.state).toBe('downloaded');
    expect(r.detail).toBe('2 files saved.');
    expect(deriveDocState({ ...base, realFiles: 1, docFetchStatus: 'complete' }).detail).toBe('1 file saved.');
  });

  it('says the portal published no files when there are none and nothing is queued or failed', () => {
    expect(deriveDocState(base).state).toBe('no_files_published');
  });

  it('is fetching on the first try and retrying (with the next try time) after a failure', () => {
    expect(deriveDocState({ ...base, jobs: { pending: 1, processing: 0, failed: 0 } }).state).toBe('fetching');
    const retry = deriveDocState({
      ...base,
      jobs: { pending: 1, processing: 0, failed: 0 },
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
    expect(
      deriveDocState({ ...base, jobs: { pending: 0, processing: 0, failed: 1 }, lastError: 'HTTP 404' })
    ).toMatchObject({
      state: 'failed',
      detail: 'HTTP 404'
    });
    expect(
      deriveDocState({ ...base, realFiles: 1, jobs: { pending: 0, processing: 0, failed: 1 }, lastError: 'timeout' })
        .detail
    ).toBe('Some documents did not download. timeout');
    expect(deriveDocState({ ...base, docFetchStatus: 'failed' }).state).toBe('failed');
    expect(deriveDocState({ ...base, realFiles: 1, docFetchStatus: 'partial' }).state).toBe('failed');
  });

  it('needs sign-in when the error says the portal wants one, while retrying or after failing', () => {
    expect(looksLikeSignInError('HTTP 403 Forbidden')).toBe(true);
    expect(looksLikeSignInError('Please log in to download')).toBe(true);
    expect(looksLikeSignInError('HTTP 503')).toBe(false);
    expect(looksLikeSignInError(null)).toBe(false);
    const failed = deriveDocState({
      ...base,
      jobs: { pending: 0, processing: 0, failed: 1 },
      lastError: 'HTTP 401 unauthorized'
    });
    expect(failed.state).toBe('needs_sign_in');
    const retrying = deriveDocState({
      ...base,
      jobs: { pending: 1, processing: 0, failed: 0 },
      retriedPending: true,
      lastError: 'HTTP 403'
    });
    expect(retrying.state).toBe('needs_sign_in');
  });

  it('keeps long errors to one short sentence', () => {
    const r = deriveDocState({ ...base, jobs: { pending: 0, processing: 0, failed: 1 }, lastError: 'x'.repeat(500) });
    expect(r.detail.length).toBeLessThanOrEqual(240);
  });
});
