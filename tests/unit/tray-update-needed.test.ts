import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const trayPath = path.resolve(__dirname, '../../scripts/tray-app.ps1');

describe('UP-9: the tray says "update needed", never "Online" (scripts/tray-app.ps1)', () => {
  it('checks for the blocked state before it says Online', () => {
    const tray = fs.readFileSync(trayPath, 'utf8');
    const tick = tray.indexOf('if (Show-BlockedState -ScanStatus $scanStatus) { return }');
    expect(tick).toBeGreaterThan(0);
    expect(tick).toBeLessThan(tray.indexOf('$isScanning = [bool]$scanStatus.isScanning'));
    // Start, restart and automatic recovery ask too.
    expect(tray.match(/Show-BlockedState -ScanStatus \$script:StartStatus/g)).toHaveLength(3);
  });

  it.runIf(process.platform === 'win32')('builds the notice only for a blocked server', () => {
    const script = `
      $ErrorActionPreference = 'Stop'
      . '${trayPath.replace(/'/g, "''")}' -NoRun
      $blocked = Get-BlockedNotice -ScanStatus ('{"isScanning":false,"blocked":"newer_database"}' | ConvertFrom-Json)
      $fine = Get-BlockedNotice -ScanStatus ('{"isScanning":false}' | ConvertFrom-Json)
      @{ status = $blocked.Status; tooltip = $blocked.Tooltip; fine = ($null -eq $fine) } | ConvertTo-Json -Compress
    `;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      timeout: 60000
    });
    expect(JSON.parse(out.trim().split(/\r?\n/).pop() as string)).toEqual({
      status: 'Status: Not started (update needed)',
      tooltip: 'Tender Tracker - Update needed',
      fine: true
    });
  });
});
