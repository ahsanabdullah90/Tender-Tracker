import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initDatabase } from '../../src/server/db/index.js';
import {
  OPEN_NOTE_STALE_MS,
  readOtherOpenNote,
  removeOpenNote,
  writeOpenNote
} from '../../src/server/services/onedrivePresence.js';
import { getOneDriveSyncStatus, startOpenNote } from '../../src/server/services/onedriveSync.js';

describe('"Open on the other PC" notes (UP-9)', () => {
  let dir = '';

  beforeEach(() => {
    initDatabase();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-open-'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const since = '2020-01-01T08:00:00.000Z';

  it('shows the other PC, never this one, and forgets a note that stopped being refreshed', () => {
    expect(writeOpenNote(dir, 'pc-a', since)).toBe(true);
    expect(readOtherOpenNote(dir, 'pc-a')).toBeNull();
    expect(readOtherOpenNote(dir, 'pc-b')).toMatchObject({ openedAt: since, hostname: os.hostname() });
    expect(readOtherOpenNote(dir, 'pc-b', Date.now() + OPEN_NOTE_STALE_MS + 60_000)).toBeNull();
    removeOpenNote(dir, 'pc-a');
    expect(readOtherOpenNote(dir, 'pc-b')).toBeNull();
  });

  it('ignores a damaged note and does not create the sync folder by itself', () => {
    fs.writeFileSync(path.join(dir, 'open-pc-x.json'), '{half');
    expect(readOtherOpenNote(dir, 'pc-b')).toBeNull();
    const missing = path.join(dir, 'not-there');
    expect(writeOpenNote(missing, 'pc-a', since)).toBe(false);
    expect(fs.existsSync(missing)).toBe(false);
  });

  it('writes while the app runs, warns about the other PC, and removes its own note on close', () => {
    writeOpenNote(dir, 'other-machine', since);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = startOpenNote({ syncDir: dir });
    expect(warn.mock.calls.join(' ')).toContain('also open on');
    expect(getOneDriveSyncStatus({ syncDir: dir }).otherPcOpen).toMatchObject({ openedAt: since });
    expect(fs.readdirSync(dir).filter(f => f.startsWith('open-'))).toHaveLength(2);
    stop();
    expect(fs.readdirSync(dir)).toEqual(['open-other-machine.json']);
  });
});
