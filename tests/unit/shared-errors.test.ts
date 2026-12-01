import { describe, it, expect, vi, afterEach } from 'vitest';
import { describeError, reportIgnoredError } from '../../src/shared/errors.js';

describe('shared/errors', () => {
  afterEach(() => vi.restoreAllMocks());

  it('describes Error, string and arbitrary values', () => {
    expect(describeError(new Error('boom'))).toBe('boom');
    expect(describeError('plain')).toBe('plain');
    expect(describeError({ code: 7 })).toBe('{"code":7}');
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(describeError(cyclic)).toBe('[object Object]');
  });

  it('reports recovered errors as a single tagged warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reportIgnoredError('Migration', new Error('table locked'));
    expect(warn).toHaveBeenCalledWith('[Migration] Recovered from error: table locked');
  });
});
