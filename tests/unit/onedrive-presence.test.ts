import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initDatabase, setAppSetting } from '../../src/server/db/index.js';
import {
  OPEN_NOTE_STALE_MS,
  readOtherOpenNote,
  removeOpenNote,
  writeOpenNote
} from '../../src/server/services/onedrivePresence.js';
import {
  SYNC_LAST_PULL_AT_KEY,
  SYNC_LAST_PUSH_AT_KEY,
  getOneDriveSyncStatus,
  startOpenNote
} from '../../src/server/services/onedriveSync.js';

describe('"Open on the other PC" notes (UP-9)', () => {
  let dir = '';

  beforeEach(() => {
    initDatabase();
    setAppSetting(SYNC_LAST_PUSH_AT_KEY, null);
    setAppSetting(SYNC_LAST_PULL_AT_KEY, null);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-open-'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const since = '2020-01-01T08:00:00.000Z';
  const write = (host: string, id = 'same-id') => writeOpenNote(dir, id, since, new Date(), host);
  const notes = () => fs.readdirSync(dir).filter(f => f.startsWith('open-'));

  it('shows the other PC and forgets a note that stopped being refreshed', () => {
    expect(write('HOME-PC')).toBe(true);
    expect(readOtherOpenNote(dir, Date.now(), 'OFFICE-PC')).toMatchObject({ openedAt: since, hostname: 'HOME-PC' });
    expect(readOtherOpenNote(dir, Date.now() + OPEN_NOTE_STALE_MS + 60_000, 'OFFICE-PC')).toBeNull();
    removeOpenNote(dir, 'same-id', 'HOME-PC');
    expect(readOtherOpenNote(dir, Date.now(), 'OFFICE-PC')).toBeNull();
  });

  it('tells PCs apart by host name even with the same database id, and never warns about this PC', () => {
    write('HOME-PC');
    write('OFFICE-PC');
    expect(notes()).toHaveLength(2);
    expect(readOtherOpenNote(dir, Date.now(), 'office-pc')).toMatchObject({ hostname: 'HOME-PC' });
    removeOpenNote(dir, 'same-id', 'OFFICE-PC');
    expect(notes()).toHaveLength(1);
    write('OFFICE-PC', 'sample-server-id');
    removeOpenNote(dir, 'same-id', 'HOME-PC');
    expect(readOtherOpenNote(dir, Date.now(), 'OFFICE-PC')).toBeNull();
  });

  it('ignores a damaged note and does not create the sync folder by itself', () => {
    fs.writeFileSync(path.join(dir, 'open-pc-x_1.json'), '{half');
    expect(readOtherOpenNote(dir)).toBeNull();
    const missing = path.join(dir, 'not-there');
    expect(writeOpenNote(missing, 'pc-a', since)).toBe(false);
    expect(fs.existsSync(missing)).toBe(false);
  });

  it('writes nothing for a database that never pushed or pulled, such as a sample server', () => {
    const stop = startOpenNote({ syncDir: dir });
    expect(notes()).toEqual([]);
    stop();
  });

  it('writes while the app runs, warns about the other PC, and removes its own note on close', () => {
    setAppSetting(SYNC_LAST_PULL_AT_KEY, since);
    write('OTHER-PC');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = startOpenNote({ syncDir: dir });
    expect(warn.mock.calls.join(' ')).toContain('also open on OTHER-PC');
    expect(getOneDriveSyncStatus({ syncDir: dir }).otherPcOpen).toMatchObject({ openedAt: since });
    expect(notes()).toHaveLength(2);
    stop();
    expect(notes()).toEqual(['open-OTHER-PC_same-id.json']);
  });
});
