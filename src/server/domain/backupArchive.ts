import { readZipArchive, verifyBackupBundle, type VerifiedBackupBundle } from './zipArchive.js';

/** A backup zip ready to restore. `legacy` marks the hand-made layout: one `<name>.db`, no manifest, no vault or proposals. */
export interface LoadedBackupArchive extends VerifiedBackupBundle {
  legacy: boolean;
}

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

/**
 * Reads a restorable backup zip. Bundles are checked against their SHA-256 manifest. A zip holding exactly one
 * SQLite `.db` file at its root (the early safety copies) is accepted too; any other zip is rejected with the
 * bundle verifier's own message.
 */
export function readBackupArchive(zipPath: string): LoadedBackupArchive {
  try {
    return { ...verifyBackupBundle(zipPath), legacy: false };
  } catch (bundleError) {
    let entries;
    try {
      entries = readZipArchive(zipPath);
    } catch {
      /* unreadable zip: report the bundle error */
      throw bundleError;
    }
    const only = entries.length === 1 ? entries[0] : null;
    if (
      only &&
      /^[^/]+\.db$/i.test(only.path) &&
      only.data.length >= 100 &&
      only.data.subarray(0, 16).equals(SQLITE_HEADER)
    ) {
      return {
        manifest: { files: [] },
        database: only,
        vaultFiles: [],
        proposalFiles: [],
        dossierFiles: [],
        legacy: true
      };
    }
    throw bundleError;
  }
}
