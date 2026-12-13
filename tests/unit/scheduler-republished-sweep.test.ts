import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/server/services/republishedDuplicates.js', () => ({
  sweepRepublishedDuplicates: () => {
    throw new Error('sweep boom');
  }
}));

import { runRepublishedDuplicatesSweep } from '../../src/server/runtime/schedulerTasks.js';

describe('startup re-published duplicates sweep guard (DED-8)', () => {
  it('reports a throwing sweep instead of letting it block the other startup steps', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(() => runRepublishedDuplicatesSweep()).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('sweep boom'));
    warn.mockRestore();
  });
});
