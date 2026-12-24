import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const trayPath = path.resolve(__dirname, '../../scripts/tray-app.ps1');

describe('UP-2: tray health notice (scripts/tray-app.ps1)', () => {
  it('claims the day on the server before it shows the balloon', () => {
    const tray = fs.readFileSync(trayPath, 'utf8');
    const claim = tray.indexOf('/api/health/notice/claim" -Method Post');
    const show = tray.indexOf('Show-TrayBalloon -Title $healthNotice.Title');
    expect(claim).toBeGreaterThan(0);
    expect(show).toBeGreaterThan(claim);
    expect(tray.slice(claim, show)).toContain('if ([bool]$claim.claimed)');
  });

  it.runIf(process.platform === 'win32')('builds a notice that opens Health, and none without a red line', () => {
    const script = `
      $ErrorActionPreference = 'Stop'
      . '${trayPath.replace(/'/g, "''")}' -NoRun
      $a = $env:TT_ALERTS | ConvertFrom-Json
      $red = Get-HealthNoticeInfo -Alerts $a
      $a.enabled = $false
      $off = Get-HealthNoticeInfo -Alerts $a
      $none = Get-HealthNoticeInfo -Alerts ('{"enabled":true,"health":null}' | ConvertFrom-Json)
      $old = Get-HealthNoticeInfo -Alerts ('{"enabled":true}' | ConvertFrom-Json)
      @{ body = $red.Body; target = $red.Target; off = ($null -eq $off); none = ($null -eq $none); old = ($null -eq $old) } | ConvertTo-Json -Compress
    `;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      env: {
        ...process.env,
        TT_ALERTS: JSON.stringify({ enabled: true, health: { day: '2026-12-24', line: 'Last backup: none.' } })
      },
      encoding: 'utf8',
      timeout: 60000
    });
    expect(JSON.parse(out.trim().split(/\r?\n/).pop() as string)).toEqual({
      body: 'Last backup: none.',
      target: 'health',
      off: true,
      none: true,
      old: true
    });
  });
});
