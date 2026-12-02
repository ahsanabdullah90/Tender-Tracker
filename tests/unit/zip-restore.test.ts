import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFullBackupBundle,
  createZipArchive,
  normalizeZipEntryPath,
  readZipArchive,
  resolveInsideRoot,
  verifyBackupBundle,
  ZipArchiveError
} from '../../src/server/domain/zipArchive.js';

describe('Upgrade 4.1: PKZIP reader & backup bundle verifier', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-zip-restore-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const makeSqlite = (file: string) => {
    const d = new Database(file);
    d.exec("CREATE TABLE tenders (id TEXT PRIMARY KEY); INSERT INTO tenders VALUES ('t-1');");
    d.close();
  };

  const makeBundle = () => {
    const dbFile = path.join(tmp, 'tender_tracker_x.db');
    makeSqlite(dbFile);
    fs.mkdirSync(path.join(tmp, 'vault', 'comp-1'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'vault', 'comp-1', 'cv.pdf'), 'CV-BYTES');
    fs.mkdirSync(path.join(tmp, 'props', 't-1'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'props', 't-1', 'draft.docx'), 'DRAFT-BYTES');
    const zip = path.join(tmp, 'bundle.zip');
    createFullBackupBundle({
      dbBackupPath: dbFile,
      firmVaultDir: path.join(tmp, 'vault'),
      proposalsDir: path.join(tmp, 'props'),
      destZipPath: zip
    });
    return zip;
  };

  it('round-trips archives written by createZipArchive with CRC-32 verification', () => {
    const zip = path.join(tmp, 'a.zip');
    createZipArchive(
      [
        { archivePath: 'one/a.txt', data: Buffer.from('hello world') },
        { archivePath: 'two.bin', data: crypto.randomBytes(4096) }
      ],
      zip
    );
    const entries = readZipArchive(zip);
    expect(entries.map(e => e.path)).toEqual(['one/a.txt', 'two.bin']);
    expect(entries[0].data.toString()).toBe('hello world');
  });

  it('verifies a valid bundle and returns its database, vault and proposal entries', () => {
    const verified = verifyBackupBundle(makeBundle());
    expect(verified.database.path).toBe('database/tender_tracker_x.db');
    expect(verified.vaultFiles.map(e => e.path)).toEqual(['firm-vault/comp-1/cv.pdf']);
    expect(verified.proposalFiles.map(e => e.path)).toEqual(['proposals/t-1/draft.docx']);
  });

  it('rejects a bundle whose entry no longer matches its manifest SHA-256 (tamper)', () => {
    const zip = makeBundle();
    const entries = readZipArchive(zip);
    const tampered = entries.map(e =>
      e.path === 'firm-vault/comp-1/cv.pdf'
        ? { archivePath: e.path, data: Buffer.from('EVIL-BYTE') }
        : {
            archivePath: e.path,
            data: e.data
          }
    );
    const out = path.join(tmp, 'tampered.zip');
    createZipArchive(tampered, out);
    expect(() => verifyBackupBundle(out)).toThrow(/SHA-256 mismatch/);
  });

  it('rejects corrupted bytes via CRC-32 / inflate checks', () => {
    const zip = makeBundle();
    const buf = fs.readFileSync(zip);
    const dataStart = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
    buf[dataStart + 2] ^= 0xff; // flip a byte inside the first entry's compressed data
    fs.writeFileSync(zip, buf);
    expect(() => verifyBackupBundle(zip)).toThrow(ZipArchiveError);
  });

  it('rejects Zip-Slip entries such as ../../etc/passwd', () => {
    const zip = path.join(tmp, 'slip.zip');
    createZipArchive([{ archivePath: '../../etc/passwd', data: Buffer.from('root:x:0:0') }], zip);
    expect(() => readZipArchive(zip)).toThrow(/Unsafe entry path/);
    expect(normalizeZipEntryPath('../../etc/passwd')).toBeNull();
    expect(normalizeZipEntryPath('C:/Windows/x')).toBeNull();
    expect(normalizeZipEntryPath('a\\..\\b')).toBeNull();
    expect(normalizeZipEntryPath('firm-vault/ok.pdf')).toBe('firm-vault/ok.pdf');
    expect(resolveInsideRoot(tmp, '../outside')).toBeNull();
    expect(resolveInsideRoot(tmp, 'inside/x')).toBe(path.resolve(tmp, 'inside', 'x'));
  });

  it('rejects entries that are missing from the manifest and non-SQLite databases', () => {
    const zip = makeBundle();
    const entries = readZipArchive(zip).map(e => ({ archivePath: e.path, data: e.data }));
    const extra = path.join(tmp, 'extra.zip');
    createZipArchive([...entries, { archivePath: 'proposals/smuggled.exe', data: Buffer.from('MZ') }], extra);
    expect(() => verifyBackupBundle(extra)).toThrow(/not listed in manifest/);

    const noManifest = path.join(tmp, 'nomanifest.zip');
    createZipArchive(
      entries.filter(e => e.archivePath !== 'manifest.json'),
      noManifest
    );
    expect(() => verifyBackupBundle(noManifest)).toThrow(/manifest\.json/);

    const notZip = path.join(tmp, 'garbage.zip');
    fs.writeFileSync(notZip, 'not a zip at all, just text that is long enough');
    expect(() => verifyBackupBundle(notZip)).toThrow(ZipArchiveError);
  });
});
