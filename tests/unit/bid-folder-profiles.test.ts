import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OpportunityStatus, Tender } from '../../src/shared/types.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import {
  captureLocalMachineState,
  restoreLocalMachineState
} from '../../src/server/db/repositories/machineSecretsRepo.js';
import { STAGE_FOLDERS } from '../../src/server/domain/bidFolderStages.js';
import { getBidFolderSettings } from '../../src/server/services/bidFolderSettings.js';
import { BidFolderSync, findMarkedFolders, saveBidFolderSettings } from '../../src/server/services/bidFolderSync.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

const P1 = DEFAULT_PROFILE_ID;
const P2 = 'profile-2-p4b-folders';

function makeTender(id: string, status: OpportunityStatus): Tender {
  return {
    id,
    title: 'Supply of IT Equipment',
    reference_no: 'KPITB-123',
    direct_url: 'https://example.gov.pk/tender/1',
    pipeline_status: status,
    cached_dossiers: []
  } as unknown as Tender;
}

/** P-4b: each profile has its own bid folder switch, location and waiting list. */
describe('OneDrive bid folders per profile (P-4b)', () => {
  let root1: string;
  let root2: string;
  const tenders = new Map<string, Tender>();
  let sync: BidFolderSync;

  const makeRoot = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-bid-profile-'));
    for (const stage of STAGE_FOLDERS) fs.mkdirSync(path.join(dir, stage));
    return dir;
  };

  beforeEach(() => {
    initDatabase();
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'bid_folders_%'").run();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    root1 = makeRoot();
    root2 = makeRoot();
    tenders.clear();
    sync = new BidFolderSync({
      getTender: id => tenders.get(id) ?? null,
      readDossier: () => null,
      recycle: async dir => fs.rmSync(dir, { recursive: true, force: true }),
      openInExplorer: () => {},
      adoptStatus: () => null,
      now: () => new Date('2026-12-23T12:00:00Z')
    });
  });

  afterEach(() => {
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'bid_folders_%'").run();
    db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
    fs.rmSync(root1, { recursive: true, force: true });
    fs.rmSync(root2, { recursive: true, force: true });
  });

  it("the default profile keeps the bare keys and another profile's settings are its own", () => {
    runWithProfile(P1, () => saveBidFolderSettings({ enabled: true, root: root1 }));
    runWithProfile(P2, () => saveBidFolderSettings({ enabled: true, root: root2 }));
    const keys = (db.prepare("SELECT key FROM app_settings WHERE key LIKE 'bid_folders_%'").all() as { key: string }[])
      .map(r => r.key)
      .sort();
    expect(keys).toEqual(
      ['bid_folders_enabled', 'bid_folders_root', `bid_folders_enabled:${P2}`, `bid_folders_root:${P2}`].sort()
    );
    expect(runWithProfile(P1, () => getBidFolderSettings().root)).toBe(root1);
    expect(runWithProfile(P2, () => getBidFolderSettings().root)).toBe(root2);
  });

  it("a new profile's bid folders stay off and never fall back to Profile 1's location", () => {
    runWithProfile(P1, () => saveBidFolderSettings({ enabled: true, root: root1 }));
    const second = runWithProfile(P2, () => getBidFolderSettings());
    expect(second.enabled).toBe(false);
    expect(second.root).toBe('');
    expect(second.rootExists).toBe(false);
  });

  it('a tender both profiles track gets one folder under each profile root, and a profile without a root does nothing', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    runWithProfile(P1, () => saveBidFolderSettings({ enabled: true, root: root1 }));
    await runWithProfile(P1, () => sync.onStatusChanged('t1'));
    await sync.sweep();
    expect([...findMarkedFolders(root1).keys()]).toEqual(['t1']);
    expect([...findMarkedFolders(root2).keys()]).toEqual([]);

    // Profile 2 has no folder set: tracking there creates nothing.
    expect(await runWithProfile(P2, () => sync.onStatusChanged('t1'))).toBeNull();
    expect([...findMarkedFolders(root2).keys()]).toEqual([]);

    runWithProfile(P2, () => saveBidFolderSettings({ enabled: true, root: root2 }));
    await runWithProfile(P2, () => sync.onStatusChanged('t1'));
    await sync.sweep();
    expect([...findMarkedFolders(root1).keys()]).toEqual(['t1']);
    expect([...findMarkedFolders(root2).keys()]).toEqual(['t1']);
  });

  it("refuses a location that equals, sits inside or contains another profile's location (P4B-2)", () => {
    runWithProfile(P1, () => saveBidFolderSettings({ enabled: true, root: root1 }));
    const overlap = (root: string) => () => runWithProfile(P2, () => saveBidFolderSettings({ root }));
    expect(overlap(root1)).toThrow(/overlaps/);
    expect(overlap(`${root1}${path.sep}`)).toThrow(/overlaps/);
    expect(overlap(path.join(root1, 'Inner'))).toThrow(/Second|overlaps/);
    expect(overlap(path.dirname(root1))).toThrow(/overlaps/);
    expect(overlap(root2)).not.toThrow();
    // Saving the same profile's own location again is fine.
    expect(() => runWithProfile(P1, () => saveBidFolderSettings({ root: root1 }))).not.toThrow();
  });

  it("one tender's folder status is kept per profile (P4B-5)", async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    runWithProfile(P1, () => saveBidFolderSettings({ enabled: true, root: root1 }));
    runWithProfile(P2, () => saveBidFolderSettings({ enabled: true, root: root2 }));
    await runWithProfile(P1, () => sync.onStatusChanged('t1'));
    expect(runWithProfile(P1, () => sync.getStatus('t1').state)).toBe('ok');
    expect(runWithProfile(P2, () => sync.getStatus('t1').state)).toBe('none');
  });

  it("another profile's folder settings stay on this PC when a OneDrive pull replaces the rest", () => {
    runWithProfile(P2, () => saveBidFolderSettings({ enabled: true, root: root2 }));
    const snapshot = captureLocalMachineState();
    expect(snapshot.settings.get(`bid_folders_root:${P2}`)).toBe(root2);
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(`bid_folders_root:${P2}`);
    db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run(`bid_folders_root:${P2}`, 'C:\\other-pc');
    restoreLocalMachineState(snapshot);
    expect(runWithProfile(P2, () => getBidFolderSettings().root)).toBe(root2);
  });
});
