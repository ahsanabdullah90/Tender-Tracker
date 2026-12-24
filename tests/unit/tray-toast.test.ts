import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const trayPath = path.resolve(__dirname, '../../scripts/tray-app.ps1');

describe('Upgrade 4.3: tray toast dispatcher (scripts/tray-app.ps1)', () => {
  it('polls the scan status alerts inside the existing tray timer and reuses Show-TrayBalloon', () => {
    const tray = fs.readFileSync(trayPath, 'utf8');
    expect(tray).toContain('function Get-ToastAlertInfo');
    expect(tray).toContain('$scanStatus.alerts');
    expect(tray).toContain('System.Collections.Generic.HashSet[string]');
    expect(tray).toMatch(/Show-TrayBalloon -Title \$toast\.Title -Message \$toast\.Body/);
  });

  it.runIf(process.platform === 'win32')('toasts each tender ID once and only on corrigenda increases', () => {
    const alerts = {
      enabled: true,
      minMatchScore: 80,
      highMatchNewCount: 2,
      urgent24hCount: 1,
      unacknowledgedCorrigendaCount: 3,
      highMatch: [
        { id: 't1', title: 'Solar Park EPC', matchScore: 91 },
        { id: 't2', title: 'IT Helpdesk', matchScore: 85 }
      ],
      urgent24h: [{ id: 't9', title: 'Bridge Repair', closingDate: '2026-12-03T10:00:00Z' }]
    };
    const script = `
      $ErrorActionPreference = 'Stop'
      . '${trayPath.replace(/'/g, "''")}' -NoRun
      $seen = New-Object 'System.Collections.Generic.HashSet[string]'
      $a = $env:TT_ALERTS | ConvertFrom-Json
      $r1 = Get-ToastAlertInfo -Alerts $a -SeenIds $seen -LastCorrigendaCount -1
      $r2 = Get-ToastAlertInfo -Alerts $a -SeenIds $seen -LastCorrigendaCount $r1.CorrigendaCount
      $a.unacknowledgedCorrigendaCount = 5
      $r3 = Get-ToastAlertInfo -Alerts $a -SeenIds $seen -LastCorrigendaCount $r2.CorrigendaCount
      $a.enabled = $false
      $r4 = Get-ToastAlertInfo -Alerts $a -SeenIds $seen
      @{ first = $r1.Body; second = $r2.Body; third = $r3.Body; thirdTarget = $r3.Target; firstTarget = $r1.Target; disabled = ($null -eq $r4) } | ConvertTo-Json -Compress
    `;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      env: { ...process.env, TT_ALERTS: JSON.stringify(alerts) },
      encoding: 'utf8',
      timeout: 60000
    });
    const result = JSON.parse(out.trim().split(/\r?\n/).pop() as string);
    expect(result.first).toBe('2 new matches scoring 80%+ | Closing within 24h: Bridge Repair');
    expect(result.second).toBeNull();
    expect(result.third).toBe('2 new corrigenda waiting in Alerts');
    expect(result.thirdTarget).toBe('alerts');
    expect(result.firstTarget).toBeNull();
    expect(result.disabled).toBe(true);
  });

  it.runIf(process.platform === 'win32')('toasts a portal turning Blocked or Quiet once, and opens Portals', () => {
    const alerts = {
      enabled: true,
      minMatchScore: 80,
      unacknowledgedCorrigendaCount: 0,
      highMatch: [],
      urgent24h: [],
      portalWatch: [{ id: 'kppra:blocked:1', portalName: 'KP PPRA', line: 'Blocked since 3 Dec' }]
    };
    const script = `
      $ErrorActionPreference = 'Stop'
      . '${trayPath.replace(/'/g, "''")}' -NoRun
      $seen = New-Object 'System.Collections.Generic.HashSet[string]'
      $a = $env:TT_ALERTS | ConvertFrom-Json
      $r1 = Get-ToastAlertInfo -Alerts $a -SeenIds $seen -LastCorrigendaCount 0
      $r2 = Get-ToastAlertInfo -Alerts $a -SeenIds $seen -LastCorrigendaCount 0
      @{ first = $r1.Body; target = $r1.Target; second = $r2.Body } | ConvertTo-Json -Compress
    `;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      env: { ...process.env, TT_ALERTS: JSON.stringify(alerts) },
      encoding: 'utf8',
      timeout: 60000
    });
    const result = JSON.parse(out.trim().split(/\r?\n/).pop() as string);
    expect(result.first).toBe('KP PPRA: Blocked since 3 Dec');
    expect(result.target).toBe('portals');
    expect(result.second).toBeNull();
  });

  it('defines Windows taskbar branding hooks in scripts/tray-app.ps1', () => {
    const tray = fs.readFileSync(trayPath, 'utf8');
    expect(tray).toContain('function Set-StandaloneWindowBranding');
    expect(tray).toContain('TenderTracker.DesktopConsole');
    expect(tray).toContain('SHGetPropertyStoreForWindow');
    expect(tray).toContain('0x0080');
  });

  it.runIf(process.platform === 'win32')('compiles and applies Set-StandaloneWindowBranding on a window handle', () => {
    const iconPath = path.resolve(__dirname, '../../public/favicon.ico');
    const script = `
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName System.Windows.Forms
      . '${trayPath.replace(/'/g, "''")}' -NoRun
      $form = New-Object System.Windows.Forms.Form
      $form.ShowInTaskbar = $false
      $handle = $form.Handle
      try {
        $ok = Set-StandaloneWindowBranding -Hwnd $handle -IconPath '${iconPath.replace(/'/g, "''")}' -RelaunchCommand 'wscript.exe "launch-desktop.vbs"'
        @{ ok = $ok } | ConvertTo-Json -Compress
      } finally {
        $form.Dispose()
      }
    `;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      timeout: 60000
    });
    const result = JSON.parse(out.trim().split(/\r?\n/).pop() as string);
    expect(result.ok).toBe(true);
  });

  it.runIf(process.platform === 'win32')(
    'exits tray host cleanly on exit code 0 (scheduled auto-close), recovers on crash codes and stops on the safety-copy code',
    () => {
      const script = `
        $ErrorActionPreference = 'Stop'
        . '${trayPath.replace(/'/g, "''")}' -NoRun
        @{
          clean = Get-ServerExitAction -ExitCode 0
          crash = Get-ServerExitAction -ExitCode 1
          blocked = Get-ServerExitAction -ExitCode 78
        } | ConvertTo-Json -Compress
      `;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
        encoding: 'utf8',
        timeout: 60000
      });
      const result = JSON.parse(out.trim().split(/\r?\n/).pop() as string);
      expect(result.clean).toBe('exit');
      expect(result.crash).toBe('recover');
      // UP-1: exit code 78 means the safety copy before an upgrade failed; restarting cannot help.
      expect(result.blocked).toBe('blocked');
    }
  );
});
