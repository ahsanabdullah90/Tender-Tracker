import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../../src/server/db/index.js';
import { currentProfileId } from '../../src/server/db/profileContext.js';
import { runForEachProfile, runForEachProfileSync, throwFirstFailure } from '../../src/server/runtime/profileJobs.js';

/** P-2a / PR-5: a per-profile background job runs once for each profile, in order, and one failure stops no other. */
const P2 = 'profile-2-jobs';
const P3 = 'profile-3-jobs';

describe('runForEachProfile', () => {
  beforeAll(() => {
    initDatabase();
  });
  const clean = () => db.prepare('DELETE FROM profiles WHERE id IN (?, ?)').run(P2, P3);
  beforeEach(clean);
  afterAll(clean);

  it('runs once for the only profile, in its context', async () => {
    const seen: string[] = [];
    const results = await runForEachProfile('test', () => {
      seen.push(currentProfileId());
    });
    expect(seen).toEqual(['profile-1']);
    expect(results).toEqual([{ profileId: 'profile-1', ok: true, value: undefined }]);
  });

  it('runs one after another with each profile active, and a failing profile does not stop the rest', async () => {
    db.prepare("INSERT INTO profiles (id, name, is_default, created_at) VALUES (?, 'Two', 0, '2090-01-01')").run(P2);
    db.prepare("INSERT INTO profiles (id, name, is_default, created_at) VALUES (?, 'Three', 0, '2090-01-02')").run(P3);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const order: string[] = [];
    const results = await runForEachProfile('test', async id => {
      order.push(`start ${currentProfileId()}`);
      await new Promise(resolve => setTimeout(resolve, 5));
      if (id === P2) throw new Error('boom');
      order.push(`end ${currentProfileId()}`);
      return id;
    });
    warn.mockRestore();
    expect(order).toEqual(['start profile-1', 'end profile-1', `start ${P2}`, `start ${P3}`, `end ${P3}`]);
    expect(results.map(r => [r.profileId, r.ok])).toEqual([
      ['profile-1', true],
      [P2, false],
      [P3, true]
    ]);
    expect(() => throwFirstFailure(results)).toThrow('boom');
  });

  it('the synchronous form does the same for sync work', () => {
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Two', 0)").run(P2);
    const seen: string[] = [];
    runForEachProfileSync('test', () => {
      seen.push(currentProfileId());
    });
    expect(seen.sort()).toEqual(['profile-1', P2].sort());
  });
});
