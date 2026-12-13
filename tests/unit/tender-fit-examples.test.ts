import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listUnlinkedFolderNames } from '../../src/server/services/bidFolderListings.js';
import { DEFAULT_FIT_PROFILE } from '../../src/shared/tenderFit.js';

describe('Tender fit: examples from the operator (MATCH-10)', () => {
  let root = '';
  const folder = (...parts: string[]) => fs.mkdirSync(path.join(root, ...parts), { recursive: true });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-folders-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('names the own folders in the stage folders, without DNK numbers, leaving out linked ones', () => {
    folder('Applied', 'NAVTTC IC');
    folder('Applied', 'Freelancing_Bootcamp_PITB');
    folder('Planned', 'DNK-26-004 UET CBE RFP');
    folder('Planned', '.hidden');
    folder('Old notes', 'Not a bid');
    folder('To Be Decided', 'DNK-26-011 Linked bid');
    fs.writeFileSync(
      path.join(root, 'To Be Decided', 'DNK-26-011 Linked bid', '.tender-tracker.json'),
      JSON.stringify({ app: 'tender-tracker', version: 2, tenderId: 't1', title: 'Linked bid', copied: [] })
    );

    expect(listUnlinkedFolderNames(root)).toEqual(['UET CBE RFP', 'Freelancing Bootcamp PITB', 'NAVTTC IC']);
    expect(listUnlinkedFolderNames(path.join(root, 'missing'))).toEqual([]);
  });

  it('states what the firm does and does not bid on', () => {
    expect(DEFAULT_FIT_PROFILE).toContain('We do not bid on construction supervision or design-supervision');
    expect(DEFAULT_FIT_PROFILE).toContain('We do bid on supplying school science, STEAM and robotics labs');
  });
});
