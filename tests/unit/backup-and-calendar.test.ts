import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import type { Tender } from '../../src/shared/types.js';
import { createFullBackupBundle } from '../../src/server/domain/zipArchive.js';
import { generateTenderIcs } from '../../src/server/services/calendarExport.js';

describe('Upgrade 3.1 & 3.4: Backup Bundles & Calendar ICS Export', () => {
  it('packages SQLite backup, Firm Vault, Proposal files, and manifest.json into a valid PKZIP bundle', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-zip-test-'));
    try {
      const dbBackup = path.join(tmpRoot, 'tender_tracker_test.db');
      const vaultDir = path.join(tmpRoot, 'firm-vault', 'comp-1');
      const propDir = path.join(tmpRoot, 'proposals', 't-1', 'snapshots');
      fs.mkdirSync(vaultDir, { recursive: true });
      fs.mkdirSync(propDir, { recursive: true });

      fs.writeFileSync(dbBackup, 'SQLITE-TEST-BYTES');
      fs.writeFileSync(path.join(vaultDir, 'letterhead.docx'), 'LETTERHEAD-BYTES');
      fs.writeFileSync(path.join(propDir, 'submitted-pack.docx'), 'PROPOSAL-BYTES');

      const destZip = path.join(tmpRoot, 'backups', 'bundle.zip');
      const result = createFullBackupBundle({
        dbBackupPath: dbBackup,
        firmVaultDir: path.join(tmpRoot, 'firm-vault'),
        proposalsDir: path.join(tmpRoot, 'proposals'),
        destZipPath: destZip
      });

      expect(result.vaultFiles).toBe(1);
      expect(result.proposalFiles).toBe(1);
      expect(result.sizeBytes).toBeGreaterThan(60);

      const buf = fs.readFileSync(destZip);
      // Starts with PK\x03\x04 local file header and contains EOCD PK\x05\x06
      expect(buf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
      expect(buf.includes(Buffer.from('manifest.json', 'utf8'))).toBe(true);
      expect(buf.includes(Buffer.from('firm-vault/comp-1/letterhead.docx', 'utf8'))).toBe(true);
      expect(buf.includes(Buffer.from('proposals/t-1/snapshots/submitted-pack.docx', 'utf8'))).toBe(true);
      expect(buf.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('generates RFC 5545 .ics calendar events with 48h and 24h reminders and escapes special characters', () => {
    const sampleTender: Tender = {
      id: 't-ics-1',
      canonical_id: 't-ics-1',
      portal_id: 'epms_ppra',
      portal_name: 'Federal PPRA',
      reference_no: 'PPRA-2026-ICS',
      title: 'Solar; Grid, Microgrid\nProject',
      organization: 'Ministry of Energy',
      description: 'Turnkey solar RFP.',
      estimated_value: null,
      location: 'Islamabad, Pakistan',
      publish_date: '2026-12-01',
      closing_date: '2026-12-20T09:00:00.000Z',
      closing_date_formatted: '20 Dec 2026',
      direct_url: 'https://epms.ppra.gov.pk/public/tenders/99',
      secondary_sources: [],
      domain_tracks: ['Solar Energy'],
      matched_keywords: ['solar'],
      match_score: 90,
      cached_dossiers: [],
      has_corrigendum: 0,
      pipeline_status: 'Preparing Bid',
      status_notes: '',
      is_bookmarked: 1,
      viewed: 1,
      created_at: '2026-12-01',
      updated_at: '2026-12-01'
    };

    const ics = generateTenderIcs([
      sampleTender,
      { ...sampleTender, id: 't-ics-nodate', closing_date: null }
    ]);

    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('UID:t-ics-1@tender-tracker.local');
    expect(ics).not.toContain('t-ics-nodate');
    expect(ics).toContain('DTSTART:20261220T090000Z');
    expect(ics).toContain('SUMMARY:[Deadline] Solar\\; Grid\\, Microgrid\\nProject');
    expect(ics).toContain('TRIGGER:-PT48H');
    expect(ics).toContain('TRIGGER:-PT24H');
    expect(ics).toContain('END:VCALENDAR');
  });
});
