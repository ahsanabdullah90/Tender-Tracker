import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

export interface ZipEntryInput {
  archivePath: string;
  data: Buffer;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Builds a standard PKZIP archive buffer (Deflate method 8) using Node's built-in `zlib`.
 */
export function buildZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const now = new Date();
  const { dosTime, dosDate } = toDosTimeDate(now);

  for (const entry of entries) {
    const cleanName = entry.archivePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // Deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // Deflate
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/**
 * Writes a standard PKZIP archive (Deflate method 8) using Node's built-in `zlib`.
 */
export function createZipArchive(
  entries: ZipEntryInput[],
  destZipPath: string
): { sizeBytes: number; entryCount: number } {
  const fullBuffer = buildZipBuffer(entries);
  fs.mkdirSync(path.dirname(destZipPath), { recursive: true });
  fs.writeFileSync(destZipPath, fullBuffer);
  return { sizeBytes: fullBuffer.length, entryCount: entries.length };
}

function collectDirectoryZipEntries(rootDir: string, archivePrefix: string): ZipEntryInput[] {
  const entries: ZipEntryInput[] = [];
  if (!rootDir || !fs.existsSync(rootDir)) return entries;

  const walk = (dir: string) => {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        walk(fullPath);
      } else if (dirent.isFile()) {
        const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
        entries.push({
          archivePath: `${archivePrefix.replace(/\/+$/, '')}/${rel}`,
          data: fs.readFileSync(fullPath)
        });
      }
    }
  };

  walk(rootDir);
  return entries;
}

/**
 * Packages the SQLite backup, Firm Vault files, Proposal drafts/snapshots, and SHA-256 manifest
 * into a single portable `.zip` archive.
 */
export function createFullBackupBundle(params: {
  dbBackupPath: string;
  firmVaultDir: string;
  proposalsDir: string;
  /** Own uploaded tender files (D2-4), already named `dossiers/<tenderId>/<file>`. */
  dossierEntries?: ZipEntryInput[];
  destZipPath: string;
}): { sizeBytes: number; vaultFiles: number; proposalFiles: number; dossierFiles: number } {
  const entries: ZipEntryInput[] = [];
  if (fs.existsSync(params.dbBackupPath)) {
    entries.push({
      archivePath: `database/${path.basename(params.dbBackupPath)}`,
      data: fs.readFileSync(params.dbBackupPath)
    });
  }

  const vaultEntries = collectDirectoryZipEntries(params.firmVaultDir, 'firm-vault');
  const proposalEntries = collectDirectoryZipEntries(params.proposalsDir, 'proposals');
  const dossierEntries = params.dossierEntries ?? [];
  entries.push(...vaultEntries, ...proposalEntries, ...dossierEntries);

  const manifest = {
    createdAt: new Date().toISOString(),
    dbFilename: path.basename(params.dbBackupPath),
    vaultFileCount: vaultEntries.length,
    proposalFileCount: proposalEntries.length,
    dossierFileCount: dossierEntries.length,
    files: entries.map(e => ({
      path: e.archivePath,
      sizeBytes: e.data.length,
      sha256: crypto.createHash('sha256').update(e.data).digest('hex')
    }))
  };

  entries.push({
    archivePath: 'manifest.json',
    data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8')
  });

  const { sizeBytes } = createZipArchive(entries, params.destZipPath);
  return {
    sizeBytes,
    vaultFiles: vaultEntries.length,
    proposalFiles: proposalEntries.length,
    dossierFiles: dossierEntries.length
  };
}

/** Raised when a `.zip` archive or backup bundle is malformed, tampered with or unsafe to extract. */
export class ZipArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipArchiveError';
  }
}

export interface ZipEntry {
  /** Normalised forward-slash relative path (validated: no `..`, no absolute, no drive letters). */
  path: string;
  data: Buffer;
}

/** Hard ceilings so a hostile archive cannot exhaust memory (zip bomb guard). */
const ZIP_MAX_ENTRIES = 20000;
const ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * Normalises an archive entry name and rejects every form of Zip-Slip path traversal:
 * absolute paths, drive letters, `..` segments, backslashes, NUL bytes and empty names.
 * Returns `null` when the entry name is unsafe.
 */
export function normalizeZipEntryPath(rawName: string): string | null {
  if (!rawName || rawName.includes('\0') || rawName.includes('\\')) return null;
  if (rawName.startsWith('/') || /^[a-zA-Z]:/.test(rawName)) return null;
  const segments = rawName.split('/');
  if (segments.some(s => s === '..' || s === '.' || s.includes(':'))) return null;
  const cleaned = segments.filter(Boolean).join('/');
  return cleaned || null;
}

/**
 * Resolves a validated archive path under `targetRoot` and proves containment with `path.resolve`
 * (`SEC-5`). Returns `null` if the result would escape `targetRoot`.
 */
export function resolveInsideRoot(targetRoot: string, relPath: string): string | null {
  const root = path.resolve(targetRoot);
  const resolved = path.resolve(root, relPath);
  return resolved.startsWith(root + path.sep) ? resolved : null;
}

function findEocdOffset(buf: Buffer): number {
  // EOCD is 22 bytes + up to 65535 bytes of comment at the end of the file.
  const minOffset = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

/**
 * Reads a PKZIP archive (stored or Deflate entries) by parsing the End Of Central Directory record
 * and Central Directory, inflating each entry with `zlib.inflateRawSync` and verifying its CRC-32.
 * Throws `ZipArchiveError` on any structural problem, unsupported feature, CRC mismatch or unsafe path.
 */
function readZipBuffer(buf: Buffer): ZipEntry[] {
  if (buf.length < 22) throw new ZipArchiveError('Archive is too small to be a zip file');
  const eocd = findEocdOffset(buf);
  if (eocd < 0) throw new ZipArchiveError('End of central directory record not found');

  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entryCount > ZIP_MAX_ENTRIES) throw new ZipArchiveError('Archive has too many entries');
  if (cdOffset + cdSize > eocd) throw new ZipArchiveError('Central directory lies outside the archive');

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  let ptr = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new ZipArchiveError('Corrupt central directory header');
    }
    const flags = buf.readUInt16LE(ptr + 8);
    const method = buf.readUInt16LE(ptr + 10);
    const crc = buf.readUInt32LE(ptr + 16);
    const compSize = buf.readUInt32LE(ptr + 20);
    const uncompSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const rawName = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString(flags & 0x0800 ? 'utf8' : 'latin1');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (flags & 0x0001) throw new ZipArchiveError(`Encrypted entries are not supported (${rawName})`);
    if (rawName.endsWith('/')) continue; // directory marker
    const safeName = normalizeZipEntryPath(rawName);
    if (!safeName) throw new ZipArchiveError(`Unsafe entry path rejected: ${rawName}`);
    if (seen.has(safeName)) throw new ZipArchiveError(`Duplicate entry: ${safeName}`);
    seen.add(safeName);

    totalBytes += uncompSize;
    if (totalBytes > ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES) throw new ZipArchiveError('Archive is too large to restore');

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new ZipArchiveError(`Corrupt local header for ${safeName}`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) throw new ZipArchiveError(`Truncated data for ${safeName}`);
    const raw = buf.subarray(dataStart, dataStart + compSize);

    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(raw);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, uncompSize) });
      } catch {
        throw new ZipArchiveError(`Could not inflate ${safeName}`);
      }
    } else {
      throw new ZipArchiveError(`Unsupported compression method ${method} for ${safeName}`);
    }
    if (data.length !== uncompSize) throw new ZipArchiveError(`Size mismatch for ${safeName}`);
    if (crc32(data) !== crc) throw new ZipArchiveError(`CRC-32 mismatch for ${safeName}`);
    entries.push({ path: safeName, data });
  }
  return entries;
}

export function readZipArchive(zipPath: string): ZipEntry[] {
  return readZipBuffer(fs.readFileSync(zipPath));
}

interface BackupBundleManifest {
  createdAt?: string;
  dbFilename?: string;
  files: { path: string; sizeBytes: number; sha256: string }[];
}

export interface VerifiedBackupBundle {
  manifest: BackupBundleManifest;
  database: ZipEntry;
  vaultFiles: ZipEntry[];
  proposalFiles: ZipEntry[];
  /** Own uploaded tender files, `dossiers/<tenderId>/<file>`; empty in bundles made before D2-4. */
  dossierFiles: ZipEntry[];
}

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

/**
 * Verifies a `*_bundle.zip` written by `createFullBackupBundle`: every entry must be listed in
 * `manifest.json` with a matching SHA-256 digest and size, only `database/`, `firm-vault/`,
 * `proposals/` and `dossiers/` roots are allowed, and exactly one SQLite database must be present.
 */
function verifyBackupBundleBuffer(buf: Buffer): VerifiedBackupBundle {
  const entries = readZipBuffer(buf);
  const manifestEntry = entries.find(e => e.path === 'manifest.json');
  if (!manifestEntry) throw new ZipArchiveError('Bundle has no manifest.json');

  let manifest: BackupBundleManifest;
  try {
    manifest = JSON.parse(manifestEntry.data.toString('utf8')) as BackupBundleManifest;
  } catch {
    throw new ZipArchiveError('manifest.json is not valid JSON');
  }
  if (!manifest || !Array.isArray(manifest.files)) throw new ZipArchiveError('manifest.json has no file list');

  const byPath = new Map(entries.filter(e => e !== manifestEntry).map(e => [e.path, e]));
  const listed = new Set<string>();
  for (const f of manifest.files) {
    if (!f || typeof f.path !== 'string' || typeof f.sha256 !== 'string') {
      throw new ZipArchiveError('manifest.json has a malformed file record');
    }
    const entry = byPath.get(f.path);
    if (!entry) throw new ZipArchiveError(`Bundle is missing ${f.path}`);
    const digest = crypto.createHash('sha256').update(entry.data).digest('hex');
    if (digest !== f.sha256.toLowerCase() || entry.data.length !== f.sizeBytes) {
      throw new ZipArchiveError(`SHA-256 mismatch for ${f.path}`);
    }
    listed.add(f.path);
  }
  for (const p of byPath.keys()) {
    if (!listed.has(p)) throw new ZipArchiveError(`Entry not listed in manifest: ${p}`);
    if (!/^(?:database|firm-vault|proposals|dossiers)\//.test(p))
      throw new ZipArchiveError(`Unexpected bundle entry: ${p}`);
  }

  const dbEntries = [...byPath.values()].filter(e => e.path.startsWith('database/'));
  if (dbEntries.length !== 1) throw new ZipArchiveError('Bundle must contain exactly one database file');
  const database = dbEntries[0];
  if (database.data.length < 100 || !database.data.subarray(0, 16).equals(SQLITE_HEADER)) {
    throw new ZipArchiveError('Bundle database is not a SQLite file');
  }

  return {
    manifest,
    database,
    vaultFiles: [...byPath.values()].filter(e => e.path.startsWith('firm-vault/')),
    proposalFiles: [...byPath.values()].filter(e => e.path.startsWith('proposals/')),
    dossierFiles: [...byPath.values()].filter(e => e.path.startsWith('dossiers/'))
  };
}

export function verifyBackupBundle(zipPath: string): VerifiedBackupBundle {
  return verifyBackupBundleBuffer(fs.readFileSync(zipPath));
}
