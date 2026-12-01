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

export function crc32(buf: Buffer): number {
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
 * Writes a standard PKZIP archive (Deflate method 8) using Node's built-in `zlib`.
 */
export function createZipArchive(
  entries: ZipEntryInput[],
  destZipPath: string
): { sizeBytes: number; entryCount: number } {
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

  const fullBuffer = Buffer.concat([...localParts, ...centralParts, eocd]);
  fs.mkdirSync(path.dirname(destZipPath), { recursive: true });
  fs.writeFileSync(destZipPath, fullBuffer);
  return { sizeBytes: fullBuffer.length, entryCount: entries.length };
}

export function collectDirectoryZipEntries(
  rootDir: string,
  archivePrefix: string
): ZipEntryInput[] {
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
  destZipPath: string;
}): { sizeBytes: number; vaultFiles: number; proposalFiles: number } {
  const entries: ZipEntryInput[] = [];
  if (fs.existsSync(params.dbBackupPath)) {
    entries.push({
      archivePath: `database/${path.basename(params.dbBackupPath)}`,
      data: fs.readFileSync(params.dbBackupPath)
    });
  }

  const vaultEntries = collectDirectoryZipEntries(params.firmVaultDir, 'firm-vault');
  const proposalEntries = collectDirectoryZipEntries(params.proposalsDir, 'proposals');
  entries.push(...vaultEntries, ...proposalEntries);

  const manifest = {
    createdAt: new Date().toISOString(),
    dbFilename: path.basename(params.dbBackupPath),
    vaultFileCount: vaultEntries.length,
    proposalFileCount: proposalEntries.length,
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
    proposalFiles: proposalEntries.length
  };
}
