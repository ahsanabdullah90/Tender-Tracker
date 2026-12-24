param(
  [switch]$StartMinimized,
  [int]$Port = 3000,
  [string]$DataDir = '',
  [switch]$NoRun
)

$ErrorActionPreference = 'Stop'

if (-not $PSBoundParameters.ContainsKey('Port')) {
  $parsedEnvPort = 0
  if ($env:PORT -and [int]::TryParse($env:PORT.Trim(), [ref]$parsedEnvPort) -and $parsedEnvPort -gt 0) {
    $Port = $parsedEnvPort
  }
}

$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Definition }
$script:ProjectRoot = Split-Path -Parent $scriptDir
$script:Port = $Port
$script:BaseUrl = "http://127.0.0.1:$Port"
$script:IconPath = Join-Path $script:ProjectRoot 'public\favicon.ico'

if ($DataDir -and $DataDir.Trim()) {
  $script:EffectiveDataDir = [System.IO.Path]::GetFullPath($DataDir.Trim())
} elseif ($env:TENDER_DATA_DIR -and $env:TENDER_DATA_DIR.Trim()) {
  $script:EffectiveDataDir = [System.IO.Path]::GetFullPath($env:TENDER_DATA_DIR.Trim())
} else {
  $script:EffectiveDataDir = Join-Path $script:ProjectRoot 'data'
}
$script:ProfileDir = Join-Path $script:EffectiveDataDir 'app-profile'
$script:LaunchLogPath = Join-Path (Join-Path $script:EffectiveDataDir 'logs') 'tray-launch.log'

function Write-TrayLaunchLog {
  param(
    [string]$Message,
    [switch]$Reset
  )

  if ([string]::IsNullOrWhiteSpace($Message) -and -not $Reset) {
    return
  }
  try {
    $logsDir = Split-Path -Parent $script:LaunchLogPath
    if (-not (Test-Path -LiteralPath $logsDir)) {
      New-Item -ItemType Directory -Path $logsDir -Force | Out-Null
    }
    $line = "[$([DateTime]::Now.ToString('yyyy-MM-dd HH:mm:ss.fff'))] $Message"
    if ($Reset) {
      Set-Content -LiteralPath $script:LaunchLogPath -Value $line -Encoding UTF8
    } else {
      Add-Content -LiteralPath $script:LaunchLogPath -Value $line -Encoding UTF8
    }
  } catch {
    # Best-effort launch diagnostics; never fail tray startup if logging fails
  }
}

function Resolve-StandaloneBrowser {
  $browsers = @(
    @{
      Engine = 'edge'
      RelativePath = 'Microsoft\Edge\Application\msedge.exe'
      Roots = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LocalAppData)
    },
    @{
      Engine = 'chrome'
      RelativePath = 'Google\Chrome\Application\chrome.exe'
      Roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LocalAppData)
    }
  )

  foreach ($browser in $browsers) {
    foreach ($root in $browser.Roots) {
      if (-not $root) { continue }
      $candidate = Join-Path $root $browser.RelativePath
      if (Test-Path -LiteralPath $candidate) {
        return @{ Engine = $browser.Engine; Path = $candidate }
      }
    }
  }

  return @{ Engine = 'default'; Path = $null }
}

function Format-TrayTooltip {
  param([string]$Text)

  if ([string]::IsNullOrWhiteSpace($Text)) {
    return 'Tender Tracker'
  }
  if ($Text.Length -le 63) {
    return $Text
  }
  return $Text.Substring(0, 60) + '...'
}

function New-ShutdownToken {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }
  return (-join ($bytes | ForEach-Object { $_.ToString('x2') }))
}

function Get-DigestAlertInfo {
  param($Digest)

  if ($null -eq $Digest) {
    return $null
  }

  $closingCount = 0
  if ($null -ne $Digest.closingSoonCount) {
    $closingCount = [int]$Digest.closingSoonCount
  }

  $unackCount = 0
  if ($null -ne $Digest.unacknowledgedCorrigendaCount) {
    $unackCount = [int]$Digest.unacknowledgedCorrigendaCount
  }

  if ($closingCount -le 0 -and $unackCount -le 0) {
    return $null
  }

  $withinHours = 48
  if ($null -ne $Digest.withinHours -and [int]$Digest.withinHours -gt 0) {
    $withinHours = [int]$Digest.withinHours
  }

  $ids = @()
  if ($null -ne $Digest.closingSoon) {
    $ids = @($Digest.closingSoon | Where-Object { $_ -and $_.id } | ForEach-Object { [string]$_.id } | Sort-Object)
  }

  $pktDate = [DateTime]::UtcNow.AddHours(5).ToString('yyyy-MM-dd')
  $key = "$pktDate|$(($ids -join ','))|$unackCount"

  $parts = @()
  if ($closingCount -gt 0) {
    if ($closingCount -eq 1 -and $Digest.closingSoon -and @($Digest.closingSoon).Count -gt 0 -and $Digest.closingSoon[0].title) {
      $title = [string]$Digest.closingSoon[0].title
      if ($title.Length -gt 70) { $title = $title.Substring(0, 67) + '...' }
      $parts += "1 bid closing within ${withinHours}h: $title"
    } else {
      $parts += "$closingCount bids closing within ${withinHours}h"
    }
  }
  if ($unackCount -gt 0) {
    $parts += "$unackCount unacknowledged corrigenda"
  }

  return @{
    Key = $key
    Title = 'Tender Tracker Alert'
    Body = ($parts -join ' | ')
  }
}

# Upgrade 4.3: builds desktop toasts from the `alerts` block of GET /api/scan/status.
# $SeenIds is a HashSet[string] owned by the caller; every tender ID is toasted at most once per
# tray session, and corrigenda only toast when the unacknowledged count goes up. A corrigenda toast
# carries Target = 'alerts', so clicking it opens the Alerts screen.
function Get-ToastAlertInfo {
  param(
    $Alerts,
    [System.Collections.Generic.HashSet[string]]$SeenIds,
    [int]$LastCorrigendaCount = -1
  )

  if ($null -eq $Alerts -or -not [bool]$Alerts.enabled -or $null -eq $SeenIds) {
    return $null
  }

  $parts = @()
  $newHigh = @()
  if ($null -ne $Alerts.highMatch) {
    $newHigh = @($Alerts.highMatch | Where-Object { $_ -and $_.id -and -not $SeenIds.Contains("high:$($_.id)") })
  }
  if ($newHigh.Count -gt 0) {
    if ($newHigh.Count -eq 1) {
      $title = [string]$newHigh[0].title
      if ($title.Length -gt 70) { $title = $title.Substring(0, 67) + '...' }
      $parts += "New $([int]$newHigh[0].matchScore)% match: $title"
    } else {
      $parts += "$($newHigh.Count) new matches scoring $([int]$Alerts.minMatchScore)%+"
    }
  }

  $newUrgent = @()
  if ($null -ne $Alerts.urgent24h) {
    $newUrgent = @($Alerts.urgent24h | Where-Object { $_ -and $_.id -and -not $SeenIds.Contains("urgent:$($_.id)") })
  }
  if ($newUrgent.Count -gt 0) {
    if ($newUrgent.Count -eq 1) {
      $title = [string]$newUrgent[0].title
      if ($title.Length -gt 70) { $title = $title.Substring(0, 67) + '...' }
      $parts += "Closing within 24h: $title"
    } else {
      $parts += "$($newUrgent.Count) bids closing within 24h"
    }
  }

  $target = $null
  $corrCount = if ($null -ne $Alerts.unacknowledgedCorrigendaCount) { [int]$Alerts.unacknowledgedCorrigendaCount } else { 0 }
  if ($LastCorrigendaCount -ge 0 -and $corrCount -gt $LastCorrigendaCount) {
    $parts += "$($corrCount - $LastCorrigendaCount) new corrigenda waiting in Alerts"
    $target = 'alerts'
  }

  # Portal watch: one toast per portal that turned Blocked or Quiet.
  $newPortal = @()
  if ($null -ne $Alerts.portalWatch) {
    $newPortal = @($Alerts.portalWatch | Where-Object { $_ -and $_.id -and -not $SeenIds.Contains("portal:$($_.id)") })
  }
  if ($newPortal.Count -eq 1) {
    $parts += "$([string]$newPortal[0].portalName): $([string]$newPortal[0].line)"
  } elseif ($newPortal.Count -gt 1) {
    $parts += "$($newPortal.Count) portals need attention"
  }
  # A portal notice opens Portals, unless the same toast also announces corrigenda (Alerts wins).
  if ($newPortal.Count -gt 0 -and $null -eq $target) { $target = 'portals' }

  foreach ($item in $newHigh) { [void]$SeenIds.Add("high:$($item.id)") }
  foreach ($item in $newUrgent) { [void]$SeenIds.Add("urgent:$($item.id)") }
  foreach ($item in $newPortal) { [void]$SeenIds.Add("portal:$($item.id)") }

  if ($parts.Count -eq 0) {
    return @{ CorrigendaCount = $corrCount; Body = $null }
  }
  return @{
    CorrigendaCount = $corrCount
    Target = $target
    Title = 'Tender Tracker'
    Body = ($parts -join ' | ')
  }
}

# UP-2: the Health page's red notice, from alerts.health of GET /api/scan/status. The server stops sending it once the
# day is claimed (POST /api/health/notice/claim), so it shows at most once a day even after a tray restart.
function Get-HealthNoticeInfo {
  param($Alerts)

  if ($null -eq $Alerts -or -not [bool]$Alerts.enabled -or $null -eq $Alerts.health) { return $null }
  $line = [string]$Alerts.health.line
  if ([string]::IsNullOrWhiteSpace($line)) { return $null }
  if ($line.Length -gt 200) { $line = $line.Substring(0, 197) + '...' }
  return @{ Title = 'Tender Tracker needs attention'; Body = $line; Target = 'health' }
}

# UP-9: a database from a newer app version. The server answers but nothing runs, so it must not look "Online".
function Get-BlockedNotice {
  param($ScanStatus)

  if ($null -eq $ScanStatus -or [string]$ScanStatus.blocked -ne 'newer_database') { return $null }
  return @{
    Status = 'Status: Not started (update needed)'
    Tooltip = 'Tender Tracker - Update needed'
    Title = 'Tender Tracker needs an update'
    Body = 'The database is newer than this app, so nothing is running. Click to see what to do.'
  }
}

function Get-ServerExitAction {
  param([int]$ExitCode)

  if ($ExitCode -eq 0) {
    return 'exit'
  }
  # UP-1: the server refused to start because the safety copy before an upgrade could not be made; restarting cannot help.
  if ($ExitCode -eq 78) {
    return 'blocked'
  }
  return 'recover'
}

function Format-TrayNetworkSummary {
  param($NetworkStatus)

  if ($null -eq $NetworkStatus -or [string]::IsNullOrWhiteSpace([string]$NetworkStatus.state)) {
    return $null
  }
  $state = [string]$NetworkStatus.state
  if ($state -eq 'offline') {
    return @{ State = 'offline'; MenuTag = 'Network: Offline (paused)'; Tooltip = 'Tender Tracker - Offline (paused)'; Balloon = 'Network offline: scans and document downloads are paused.' }
  }
  if ($state -eq 'degraded') {
    return @{ State = 'degraded'; MenuTag = 'Network: Slow (heavy paused)'; Tooltip = 'Tender Tracker - Slow network'; Balloon = 'Slow network detected: deep scans and PDF downloads are paused; quick scans remain available.' }
  }
  $ms = if ($null -ne $NetworkStatus.latencyMs) { " ($([int]$NetworkStatus.latencyMs)ms)" } else { '' }
  return @{ State = 'online'; MenuTag = "Network: Healthy$ms"; Tooltip = 'Tender Tracker - Online'; Balloon = "Network healthy$ms." }
}

function Initialize-WindowBrandingHelper {
  if ('TenderTrackerWindowBranding' -as [type]) {
    return $true
  }
  $code = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class TenderTrackerWindowBranding {
  [StructLayout(LayoutKind.Sequential)]
  private struct PROPERTYKEY {
    public Guid fmtid;
    public uint pid;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct PROPVARIANT {
    public ushort vt;
    public ushort wReserved1;
    public ushort wReserved2;
    public ushort wReserved3;
    public IntPtr p;
    public IntPtr p2;
  }

  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IPropertyStore {
    int GetCount(out uint cProps);
    int GetAt(uint iProp, out PROPERTYKEY pkey);
    int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
    int Commit();
  }

  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("shell32.dll")]
  private static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore propertyStore);

  [DllImport("ole32.dll")]
  private static extern int PropVariantClear(ref PROPVARIANT pvar);

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr LoadImage(IntPtr hinst, string lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

  [DllImport("user32.dll", CharSet = CharSet.Auto)]
  private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

  [DllImport("user32.dll")]
  private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  private static readonly Guid FMTID_AppUserModel = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
  private static readonly Dictionary<string, IntPtr> BigIcons = new Dictionary<string, IntPtr>(StringComparer.OrdinalIgnoreCase);
  private static readonly Dictionary<string, IntPtr> SmallIcons = new Dictionary<string, IntPtr>(StringComparer.OrdinalIgnoreCase);

  private static void SetStringProp(IPropertyStore store, uint pid, string value) {
    if (string.IsNullOrEmpty(value)) return;
    PROPERTYKEY key = new PROPERTYKEY { fmtid = FMTID_AppUserModel, pid = pid };
    PROPVARIANT pv = new PROPVARIANT { vt = 31, p = Marshal.StringToCoTaskMemUni(value) };
    try {
      store.SetValue(ref key, ref pv);
    } finally {
      PropVariantClear(ref pv);
    }
  }

  public static bool ApplyBranding(IntPtr hwnd, string iconPath, string appId, string displayName, string relaunchCommand) {
    if (hwnd == IntPtr.Zero) return false;
    Guid iid = new Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99");
    IPropertyStore store = null;
    try {
      int hr = SHGetPropertyStoreForWindow(hwnd, ref iid, out store);
      if (hr == 0 && store != null) {
        SetStringProp(store, 5, appId);
        if (!string.IsNullOrEmpty(iconPath)) {
          SetStringProp(store, 3, iconPath + ",0");
        }
        SetStringProp(store, 4, displayName);
        SetStringProp(store, 2, relaunchCommand);
        store.Commit();
      }
    } finally {
      if (store != null) Marshal.ReleaseComObject(store);
    }

    if (!string.IsNullOrEmpty(iconPath)) {
      IntPtr hBig;
      if (!BigIcons.TryGetValue(iconPath, out hBig)) {
        hBig = LoadImage(IntPtr.Zero, iconPath, 1, 32, 32, 0x0010);
        if (hBig != IntPtr.Zero) BigIcons[iconPath] = hBig;
      }
      IntPtr hSmall;
      if (!SmallIcons.TryGetValue(iconPath, out hSmall)) {
        hSmall = LoadImage(IntPtr.Zero, iconPath, 1, 16, 16, 0x0010);
        if (hSmall != IntPtr.Zero) SmallIcons[iconPath] = hSmall;
      }
      IntPtr res;
      if (hBig != IntPtr.Zero) SendMessageTimeout(hwnd, 0x0080, (IntPtr)1, hBig, 0x0002, 500, out res);
      if (hSmall != IntPtr.Zero) SendMessageTimeout(hwnd, 0x0080, IntPtr.Zero, hSmall, 0x0002, 500, out res);
    }
    return true;
  }

  public static IntPtr[] FindTenderTrackerWindows(int preferredPid) {
    List<IntPtr> result = new List<IntPtr>();
    EnumWindows((hwnd, lParam) => {
      if (!IsWindowVisible(hwnd)) return true;
      StringBuilder sb = new StringBuilder(256);
      if (GetWindowText(hwnd, sb, sb.Capacity) <= 0) return true;
      string title = sb.ToString();
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      bool titleMatches = title.IndexOf("Tender Tracker", StringComparison.OrdinalIgnoreCase) >= 0;
      if (!titleMatches && (preferredPid <= 0 || pid != (uint)preferredPid)) return true;
      try {
        string procName = Process.GetProcessById((int)pid).ProcessName;
        if (procName.Equals("msedge", StringComparison.OrdinalIgnoreCase) || procName.Equals("chrome", StringComparison.OrdinalIgnoreCase)) {
          result.Add(hwnd);
        }
      } catch {
      }
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }
}
'@
  Add-Type -TypeDefinition $code -Language CSharp -ErrorAction Stop | Out-Null
  return $true
}

function Set-StandaloneWindowBranding {
  param(
    [IntPtr]$Hwnd,
    [string]$IconPath = $script:IconPath,
    [string]$AppUserModelId = 'TenderTracker.DesktopConsole',
    [string]$DisplayName = 'Tender Tracker',
    [string]$RelaunchCommand = ''
  )
  if ($Hwnd -eq [IntPtr]::Zero) {
    return $false
  }
  try {
    $null = Initialize-WindowBrandingHelper
    $resolvedIcon = if ($IconPath -and (Test-Path -LiteralPath $IconPath)) { $IconPath } else { '' }
    return [TenderTrackerWindowBranding]::ApplyBranding($Hwnd, $resolvedIcon, $AppUserModelId, $DisplayName, $RelaunchCommand)
  } catch {
    Write-TrayLaunchLog "Window branding failed: $($_.Exception.Message)"
    return $false
  }
}

function Schedule-WindowBranding {
  param(
    [int]$PreferredPid = 0
  )
  try {
    $null = Initialize-WindowBrandingHelper
  } catch {
    return
  }

  $launchVbs = Join-Path $script:ProjectRoot 'scripts\launch-desktop.vbs'
  $relaunchCmd = "wscript.exe `"$launchVbs`""
  $branded = New-Object 'System.Collections.Generic.HashSet[Int64]'

  $tryBrand = {
    $wins = [TenderTrackerWindowBranding]::FindTenderTrackerWindows($PreferredPid)
    foreach ($hwnd in $wins) {
      $key = $hwnd.ToInt64()
      if (-not $branded.Contains($key)) {
        if (Set-StandaloneWindowBranding -Hwnd $hwnd -IconPath $script:IconPath -RelaunchCommand $relaunchCmd) {
          [void]$branded.Add($key)
        }
      }
    }
    return ($wins.Length -gt 0 -and $branded.Count -ge $wins.Length)
  }

  if ([System.Windows.Forms.Application]::MessageLoop) {
    $timer = New-Object System.Windows.Forms.Timer
    $timer.Interval = 300
    $ticks = 0
    $timer.Add_Tick({
      $ticks++
      $done = $false
      try {
        $done = & $tryBrand
      } catch {
        $done = $true
      }
      if ($done -or $ticks -ge 30) {
        $timer.Stop()
        $timer.Dispose()
      }
    }.GetNewClosure())
    $timer.Start()
  } else {
    for ($i = 0; $i -lt 12; $i++) {
      Start-Sleep -Milliseconds 250
      if (& $tryBrand) { break }
    }
  }
}

function Open-StandaloneWindow {
  param([string]$Section)
  $url = if ($Section) { "$script:BaseUrl/?section=$Section" } else { $script:BaseUrl }
  $browser = Resolve-StandaloneBrowser
  if ($browser.Path) {
    if (-not (Test-Path -LiteralPath $script:ProfileDir)) {
      New-Item -ItemType Directory -Path $script:ProfileDir -Force | Out-Null
    }
    $args = @(
      "--app=$url",
      "--user-data-dir=`"$script:ProfileDir`"",
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1360,860'
    )
    $proc = Start-Process -FilePath $browser.Path -ArgumentList $args -PassThru
    $pidArg = if ($proc) { $proc.Id } else { 0 }
    Schedule-WindowBranding -PreferredPid $pidArg
  } else {
    Start-Process $url | Out-Null
  }
}

if ($NoRun) {
  return
}

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\TenderTrackerTrayHost_$($script:Port)", [ref]$createdNew)
if (-not $createdNew) {
  if (-not $StartMinimized) {
    Open-StandaloneWindow
  }
  $mutex.Dispose()
  exit 0
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
[System.Net.ServicePointManager]::Expect100Continue = $false

$script:OwnsServer = $false
$script:ServerProcess = $null
$script:ShutdownToken = $null
$script:Stopping = $false
$script:Restarting = $false
$script:ServerCrashWarned = $false
$script:AutoRestartTimestamps = @()
$script:WasScanning = $false
$script:TrayStartedScan = $false
$script:LastDigestAlertKey = ''
$script:LastClosingCount = $null
$script:LastNetworkState = 'online'
$script:LastNetworkPollUtc = [DateTime]::MinValue
$script:ToastSeenIds = New-Object 'System.Collections.Generic.HashSet[string]'
$script:LastToastCorrigendaCount = -1
$script:LastBalloonSection = $null
$script:StartStatus = $null
$script:BlockedWarned = $false

function Open-DefaultBrowser {
  Start-Process $script:BaseUrl | Out-Null
}

# Shows the update-needed state (one balloon that opens the page) and returns whether the app is blocked.
function Show-BlockedState {
  param($ScanStatus)

  $notice = Get-BlockedNotice -ScanStatus $ScanStatus
  if ($null -eq $notice) {
    $script:BlockedWarned = $false
    return $false
  }
  $script:StatusItem.Text = $notice.Status
  $script:NotifyIcon.Text = Format-TrayTooltip $notice.Tooltip
  if (-not $script:BlockedWarned) {
    $script:BlockedWarned = $true
    Show-TrayBalloon -Title $notice.Title -Message $notice.Body -Icon ([System.Windows.Forms.ToolTipIcon]::Warning)
  }
  return $true
}

function Test-ServerHealthy {
  $client = New-Object System.Net.Sockets.TcpClient
  $tcpReady = $false
  try {
    $iar = $client.BeginConnect('127.0.0.1', $script:Port, $null, $null)
    if ($iar.AsyncWaitHandle.WaitOne(150, $false) -and $client.Connected) {
      $client.EndConnect($iar)
      $tcpReady = $true
    }
  } catch {
    $tcpReady = $false
  } finally {
    try { $client.Close() } catch {}
    try { $client.Dispose() } catch {}
  }

  if (-not $tcpReady) {
    return $false
  }

  try {
    $script:StartStatus = Invoke-RestMethod -Uri "$script:BaseUrl/api/scan/status" -Method Get -TimeoutSec 2
    return $true
  } catch {
    return $false
  }
}

function Ensure-ProductionBuild {
  $distHtml = Join-Path $script:ProjectRoot 'dist\index.html'
  $distServer = Join-Path $script:ProjectRoot 'dist-server\server.mjs'
  if ((Test-Path -LiteralPath $distHtml) -and (Test-Path -LiteralPath $distServer)) {
    $oldestBuildUtc = [Math]::Min(
      (Get-Item -LiteralPath $distHtml).LastWriteTimeUtc.Ticks,
      (Get-Item -LiteralPath $distServer).LastWriteTimeUtc.Ticks
    )
    $newestSourceUtc = 0L
    foreach ($rel in @('server.ts', 'index.html', 'package.json')) {
      $p = Join-Path $script:ProjectRoot $rel
      if (Test-Path -LiteralPath $p) {
        $t = (Get-Item -LiteralPath $p).LastWriteTimeUtc.Ticks
        if ($t -gt $newestSourceUtc) { $newestSourceUtc = $t }
      }
    }
    $srcDir = Join-Path $script:ProjectRoot 'src'
    if (Test-Path -LiteralPath $srcDir) {
      Get-ChildItem -LiteralPath $srcDir -Recurse -File | ForEach-Object {
        if ($_.LastWriteTimeUtc.Ticks -gt $newestSourceUtc) {
          $newestSourceUtc = $_.LastWriteTimeUtc.Ticks
        }
      }
    }
    if ($newestSourceUtc -le $oldestBuildUtc) {
      return
    }
  }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'cmd.exe'
  $psi.Arguments = '/c npm run build'
  $psi.WorkingDirectory = $script:ProjectRoot
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden

  $buildProc = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $buildProc) {
    throw 'Failed to start npm run build.'
  }
  $buildProc.WaitForExit()
  $code = $buildProc.ExitCode
  $buildProc.Dispose()
  if ($code -ne 0) {
    throw "Production build failed with exit code $code."
  }
}

function Start-TenderServer {
  Write-TrayLaunchLog 'Checking production build...'
  Ensure-ProductionBuild

  $nodeCmd = Get-Command node.exe -ErrorAction Stop
  $serverBundle = Join-Path $script:ProjectRoot 'dist-server\server.mjs'
  $script:ShutdownToken = New-ShutdownToken

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $nodeCmd.Source
  $psi.Arguments = "`"$serverBundle`" --production"
  $psi.WorkingDirectory = $script:ProjectRoot
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
  $psi.RedirectStandardOutput = $false
  $psi.RedirectStandardError = $false

  $psi.EnvironmentVariables['PORT'] = "$($script:Port)"
  $psi.EnvironmentVariables['HOST'] = '127.0.0.1'
  $psi.EnvironmentVariables['NODE_ENV'] = 'production'
  $psi.EnvironmentVariables['TENDER_SHUTDOWN_TOKEN'] = $script:ShutdownToken
  $psi.EnvironmentVariables['TENDER_DATA_DIR'] = $script:EffectiveDataDir

  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $proc = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $proc) {
    throw 'Failed to start Node.js server process.'
  }
  $script:ServerProcess = $proc
  $script:ServerCrashWarned = $false
  Write-TrayLaunchLog "Spawned Node server (PID=$($proc.Id), exe=$($nodeCmd.Source))"

  $deadline = [DateTime]::UtcNow.AddSeconds(120)
  while ([DateTime]::UtcNow -lt $deadline) {
    if ($proc.HasExited) {
      $code = $proc.ExitCode
      Write-TrayLaunchLog "Node server exited early with code $code after $($sw.ElapsedMilliseconds)ms."
      if ($code -eq 78) {
        throw 'Tender Tracker could not make the safety copy of the database before upgrading it, so it did not start. Nothing was changed. Free some disk space or check that the data folder can be written to, then start Tender Tracker again.'
      }
      throw "Tender Tracker server exited early with code $code."
    }
    if (Test-ServerHealthy) {
      Write-TrayLaunchLog "Server healthy at $script:BaseUrl in $($sw.ElapsedMilliseconds)ms."
      return
    }
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 300
  }

  try {
    if (-not $proc.HasExited) { $proc.Kill() }
  } catch {}
  try { $proc.Dispose() } catch {}
  if ($script:ServerProcess -eq $proc) { $script:ServerProcess = $null }
  Write-TrayLaunchLog "Timed out waiting for server at $script:BaseUrl after 120 seconds."
  throw "Tender Tracker server did not respond on $script:BaseUrl within 120 seconds."
}

function Stop-TenderServer {
  if ($script:OwnsServer -and $null -ne $script:ServerProcess) {
    try {
      if (-not $script:ServerProcess.HasExited) {
        if ($script:ShutdownToken) {
          try {
            $headers = @{ 'X-Shutdown-Token' = $script:ShutdownToken }
            $null = Invoke-RestMethod -Uri "$script:BaseUrl/api/system/shutdown" -Method Post -Headers $headers -TimeoutSec 4
          } catch {
            # Fallback to WaitForExit / Kill below if HTTP shutdown fails
          }
        }
        # Allow up to 12s for close-sync OneDrive push and clean database shutdown
        $exited = $script:ServerProcess.WaitForExit(12000)
        if (-not $exited -and -not $script:ServerProcess.HasExited) {
          try { $script:ServerProcess.Kill() } catch {}
        }
      }
    } catch {
      # Best-effort shutdown
    } finally {
      try { $script:ServerProcess.Dispose() } catch {}
    }
  }
  $script:ServerProcess = $null
  $script:ShutdownToken = $null
}

function Show-TrayBalloon {
  param(
    [string]$Title,
    [string]$Message,
    [System.Windows.Forms.ToolTipIcon]$Icon = [System.Windows.Forms.ToolTipIcon]::Info,
    # The app screen a click on this balloon opens ('alerts', 'portals' or 'health'), or none for the start page.
    [string]$Section = $null
  )

  $script:LastBalloonSection = $Section

  if ($null -ne $script:NotifyIcon -and -not [string]::IsNullOrWhiteSpace($Message)) {
    $script:NotifyIcon.ShowBalloonTip(5000, $Title, $Message, $Icon)
  }
}

function Update-DigestState {
  param([switch]$Notify)

  try {
    $digest = Invoke-RestMethod -Uri "$script:BaseUrl/api/system/digest" -Method Get -TimeoutSec 2
    if ($null -ne $digest.closingSoonCount) {
      $script:LastClosingCount = [int]$digest.closingSoonCount
    }
    if ($Notify) {
      $alert = Get-DigestAlertInfo -Digest $digest
      if ($null -ne $alert -and $alert.Key -ne $script:LastDigestAlertKey) {
        $script:LastDigestAlertKey = $alert.Key
        Show-TrayBalloon -Title $alert.Title -Message $alert.Body
      }
    }
  } catch {
    # Ignore transient poll errors
  }

  $null = Update-NetworkState
}

function Update-NetworkState {
  param([switch]$Force, [switch]$Notify)

  try {
    $uri = if ($Force) { "$script:BaseUrl/api/system/network/check" } else { "$script:BaseUrl/api/system/network" }
    $method = if ($Force) { 'Post' } else { 'Get' }
    $timeout = if ($Force) { 8 } else { 2 }
    $net = Invoke-RestMethod -Uri $uri -Method $method -TimeoutSec $timeout
    $summary = Format-TrayNetworkSummary -NetworkStatus $net
    if ($null -ne $summary) {
      $script:LastNetworkState = $summary.State
      $script:LastNetworkPollUtc = [DateTime]::UtcNow
      if ($Notify) {
        $icon = if ($summary.State -eq 'offline' -or $summary.State -eq 'degraded') { [System.Windows.Forms.ToolTipIcon]::Warning } else { [System.Windows.Forms.ToolTipIcon]::Info }
        Show-TrayBalloon -Title 'Tender Tracker' -Message $summary.Balloon -Icon $icon
      }
      return $summary
    }
  } catch {
    # Ignore transient poll errors
  }
  return $null
}

try {
  Write-TrayLaunchLog -Reset -Message "Tray host starting (Port=$script:Port, DataDir=$script:EffectiveDataDir)"
  if (Test-ServerHealthy) {
    $script:OwnsServer = $false
    Write-TrayLaunchLog "Attached to existing server at $script:BaseUrl."
  } else {
    $script:OwnsServer = $true
    Start-TenderServer
  }
} catch {
  $errMsg = $_.Exception.Message
  Write-TrayLaunchLog "Startup failed: $errMsg"
  Stop-TenderServer
  try { $mutex.ReleaseMutex() } catch {}
  $mutex.Dispose()
  [System.Windows.Forms.MessageBox]::Show(
    "Unable to start Tender Tracker:`n`n$errMsg`n`nDiagnostic log: $script:LaunchLogPath",
    'Tender Tracker',
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Error
  ) | Out-Null
  exit 1
}

$trayIcon = $null
if (Test-Path -LiteralPath $script:IconPath) {
  try {
    $trayIcon = New-Object System.Drawing.Icon($script:IconPath)
  } catch {
    $trayIcon = $null
  }
}
if ($null -eq $trayIcon) {
  $trayIcon = [System.Drawing.SystemIcons]::Application
}

$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
$notifyIcon.Icon = $trayIcon
$notifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Online'
$notifyIcon.Visible = $true
$script:NotifyIcon = $notifyIcon

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$openItem = New-Object System.Windows.Forms.ToolStripMenuItem('Open Tender Tracker')
$openItem.Font = New-Object System.Drawing.Font($openItem.Font, [System.Drawing.FontStyle]::Bold)
$openItem.Add_Click({ Open-StandaloneWindow })
[void]$menu.Items.Add($openItem)

$openBrowserItem = New-Object System.Windows.Forms.ToolStripMenuItem('Open in Default Browser')
$openBrowserItem.Add_Click({ Open-DefaultBrowser })
[void]$menu.Items.Add($openBrowserItem)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

function Start-TrayScan {
  param(
    [ValidateSet('quick', 'deep')][string]$Depth,
    [string]$StartedMessage,
    [string]$FailedMessage
  )
  try {
    $body = (@{ depth = $Depth } | ConvertTo-Json -Compress)
    $resp = Invoke-RestMethod -Uri "$script:BaseUrl/api/scan/start" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 4
    if ($resp -and (-not [bool]$resp.isScanning) -and -not [string]::IsNullOrWhiteSpace([string]$resp.pausedReason)) {
      Show-TrayBalloon -Title 'Tender Tracker' -Message ([string]$resp.pausedReason) -Icon ([System.Windows.Forms.ToolTipIcon]::Warning)
      $null = Update-NetworkState
      return
    }
    $script:TrayStartedScan = $true
    $script:WasScanning = $true
    if ($null -ne $script:StatusTimer -and $script:StatusTimer.Interval -ne 10000) {
      $script:StatusTimer.Interval = 10000
    }
    Show-TrayBalloon -Title 'Tender Tracker' -Message $StartedMessage
  } catch {
    Show-TrayBalloon -Title 'Tender Tracker' -Message $FailedMessage -Icon ([System.Windows.Forms.ToolTipIcon]::Warning)
  }
}

$quickScanItem = New-Object System.Windows.Forms.ToolStripMenuItem('Run Quick Scan')
$quickScanItem.Add_Click({
  Start-TrayScan -Depth 'quick' -StartedMessage 'Quick scan started in the background.' -FailedMessage 'Could not start quick scan.'
})
[void]$menu.Items.Add($quickScanItem)

$deepScanItem = New-Object System.Windows.Forms.ToolStripMenuItem('Run Deep Scan')
$deepScanItem.Add_Click({
  Start-TrayScan -Depth 'deep' -StartedMessage 'Deep multi-page scan started in the background.' -FailedMessage 'Could not start deep scan.'
})
[void]$menu.Items.Add($deepScanItem)

$initialStatusText = if ($script:OwnsServer) { 'Status: Online' } else { 'Status: Attached to existing server' }
$statusItem = New-Object System.Windows.Forms.ToolStripMenuItem($initialStatusText)
$statusItem.Enabled = $false
[void]$menu.Items.Add($statusItem)
$script:StatusItem = $statusItem

$recheckNetItem = New-Object System.Windows.Forms.ToolStripMenuItem('Recheck Network')
$recheckNetItem.Add_Click({
  $summary = Update-NetworkState -Force -Notify
  if ($null -ne $summary -and -not $script:WasScanning) {
    $prefix = if ($script:OwnsServer) { 'Online' } else { 'Attached' }
    if ($summary.State -eq 'offline' -or $summary.State -eq 'degraded') {
      $script:StatusItem.Text = "Status: $prefix | $($summary.MenuTag)"
      $script:NotifyIcon.Text = Format-TrayTooltip $summary.Tooltip
    } else {
      $script:StatusItem.Text = "Status: $prefix"
      $script:NotifyIcon.Text = Format-TrayTooltip "Tender Tracker - $prefix"
    }
  }
})
[void]$menu.Items.Add($recheckNetItem)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$openDataItem = New-Object System.Windows.Forms.ToolStripMenuItem('Open Data Folder')
$openDataItem.Add_Click({
  if (-not (Test-Path -LiteralPath $script:EffectiveDataDir)) {
    New-Item -ItemType Directory -Path $script:EffectiveDataDir -Force | Out-Null
  }
  Start-Process explorer.exe -ArgumentList "`"$script:EffectiveDataDir`"" | Out-Null
})
[void]$menu.Items.Add($openDataItem)

$openLogItem = New-Object System.Windows.Forms.ToolStripMenuItem('Open Latest Log')
$openLogItem.Add_Click({
  $logsDir = Join-Path $script:EffectiveDataDir 'logs'
  $latest = $null
  if (Test-Path -LiteralPath $logsDir) {
    $latest = Get-ChildItem -LiteralPath $logsDir -Filter 'session-*.log' -File -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending |
      Select-Object -First 1
  }
  if ($latest) {
    Start-Process notepad.exe -ArgumentList "`"$($latest.FullName)`"" | Out-Null
  } else {
    Show-TrayBalloon -Title 'Tender Tracker' -Message 'No session logs found yet.'
  }
})
[void]$menu.Items.Add($openLogItem)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$restartItem = New-Object System.Windows.Forms.ToolStripMenuItem('Restart Server')
$restartItem.Enabled = $script:OwnsServer
$restartItem.Add_Click({
  if ($script:Restarting) { return }
  $script:Restarting = $true
  $statusTimer.Stop()
  try {
    $script:AutoRestartTimestamps = @()
    $script:ServerCrashWarned = $false
    $script:StatusItem.Text = 'Status: Restarting...'
    $script:NotifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Restarting...'
    Stop-TenderServer
    $script:OwnsServer = $true
    $script:BlockedWarned = $false
    Start-TenderServer
    if (-not (Show-BlockedState -ScanStatus $script:StartStatus)) {
      $script:StatusItem.Text = 'Status: Online'
      $script:NotifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Online'
      Show-TrayBalloon -Title 'Tender Tracker' -Message 'Server restarted cleanly.'
    }
  } catch {
    $script:OwnsServer = $false
    $script:StatusItem.Text = 'Status: Restart failed'
    Show-TrayBalloon -Title 'Tender Tracker' -Message "Server restart failed: $($_.Exception.Message)" -Icon ([System.Windows.Forms.ToolTipIcon]::Error)
  } finally {
    $script:Restarting = $false
    if (-not $script:Stopping) {
      $statusTimer.Start()
    }
  }
})
[void]$menu.Items.Add($restartItem)
$script:RestartItem = $restartItem

$quitItem = New-Object System.Windows.Forms.ToolStripMenuItem('Quit Tender Tracker')
$quitItem.Add_Click({
  $script:Stopping = $true
  Stop-TenderServer
  [System.Windows.Forms.Application]::Exit()
})
[void]$menu.Items.Add($quitItem)

$notifyIcon.ContextMenuStrip = $menu
$notifyIcon.Add_DoubleClick({ Open-StandaloneWindow })
$notifyIcon.Add_BalloonTipClicked({ Open-StandaloneWindow -Section $script:LastBalloonSection })

$sessionEndingHandler = [Microsoft.Win32.SessionEndingEventHandler]{
  param($sender, $e)
  $script:Stopping = $true
  Stop-TenderServer
  [System.Windows.Forms.Application]::Exit()
}
[Microsoft.Win32.SystemEvents]::add_SessionEnding($sessionEndingHandler)

$statusTimer = New-Object System.Windows.Forms.Timer
$script:StatusTimer = $statusTimer
$statusTimer.Interval = 60000
$statusTimer.Add_Tick({
  if ($script:Stopping -or $script:Restarting) { return }

  if ($script:OwnsServer -and $null -ne $script:ServerProcess -and $script:ServerProcess.HasExited) {
    $exitCode = 1
    try { $exitCode = [int]$script:ServerProcess.ExitCode } catch { $exitCode = 1 }
    if ((Get-ServerExitAction -ExitCode $exitCode) -eq 'exit') {
      Write-TrayLaunchLog 'Background server exited cleanly (code 0, e.g. scheduled auto-close); closing tray host.'
      $script:Stopping = $true
      $script:ServerProcess = $null
      $script:ShutdownToken = $null
      [System.Windows.Forms.Application]::Exit()
      return
    }

    if ((Get-ServerExitAction -ExitCode $exitCode) -eq 'blocked') {
      $script:OwnsServer = $false
      $script:StatusItem.Text = 'Status: Not started (safety copy failed)'
      $script:NotifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Not started'
      if (-not $script:ServerCrashWarned) {
        $script:ServerCrashWarned = $true
        Show-TrayBalloon -Title 'Tender Tracker did not start' -Message 'It could not make the safety copy of the database before upgrading. Nothing was changed. Free some disk space, then choose Restart Server.' -Icon ([System.Windows.Forms.ToolTipIcon]::Error)
      }
      return
    }

    $cutoff = (Get-Date).AddMinutes(-10)
    $script:AutoRestartTimestamps = @($script:AutoRestartTimestamps | Where-Object { $_ -gt $cutoff })

    if ($script:AutoRestartTimestamps.Count -lt 3) {
      $script:AutoRestartTimestamps += (Get-Date)
      $script:Restarting = $true
      try {
        $script:StatusItem.Text = 'Status: Recovering server...'
        $script:NotifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Recovering...'
        Stop-TenderServer
        Start-TenderServer
        if (-not (Show-BlockedState -ScanStatus $script:StartStatus)) {
          $script:StatusItem.Text = 'Status: Online'
          $script:NotifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Online'
          Show-TrayBalloon -Title 'Tender Tracker' -Message 'Background server restarted automatically after an unexpected exit.'
        }
        return
      } catch {
        # Fall through to manual-restart warning if recovery fails
      } finally {
        $script:Restarting = $false
      }
    }

    $script:OwnsServer = $false
    $script:StatusItem.Text = 'Status: Server stopped'
    $script:NotifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Server stopped'
    if (-not $script:ServerCrashWarned) {
      $script:ServerCrashWarned = $true
      Show-TrayBalloon -Title 'Tender Tracker' -Message 'Background server stopped repeatedly. Click Restart Server or relaunch Tender Tracker.' -Icon ([System.Windows.Forms.ToolTipIcon]::Error)
    }
    return
  }

  try {
    $scanStatus = Invoke-RestMethod -Uri "$script:BaseUrl/api/scan/status" -Method Get -TimeoutSec 2
    if (Show-BlockedState -ScanStatus $scanStatus) { return }
    $isScanning = [bool]$scanStatus.isScanning

    $desiredInterval = if ($isScanning) { 10000 } else { 60000 }
    if ($statusTimer.Interval -ne $desiredInterval) {
      $statusTimer.Interval = $desiredInterval
    }

    if ($script:WasScanning -and -not $isScanning) {
      if ($script:TrayStartedScan) {
        $script:TrayStartedScan = $false
        $newCount = if ($null -ne $scanStatus.newTendersFound) { [int]$scanStatus.newTendersFound } else { 0 }
        $corrCount = if ($null -ne $scanStatus.corrigendaFound) { [int]$scanStatus.corrigendaFound } else { 0 }
        Show-TrayBalloon -Title 'Tender Tracker' -Message "Scan complete: $newCount new, $corrCount amended."
      }
      Update-DigestState -Notify
    }
    $script:WasScanning = $isScanning

    # Upgrade 4.3: high-match / 24h-deadline / corrigenda toasts, deduplicated per tender ID.
    if ($null -ne $scanStatus.alerts) {
      $toast = Get-ToastAlertInfo -Alerts $scanStatus.alerts -SeenIds $script:ToastSeenIds -LastCorrigendaCount $script:LastToastCorrigendaCount
      if ($null -ne $toast) {
        $script:LastToastCorrigendaCount = [int]$toast.CorrigendaCount
        if ($toast.Body) {
          Show-TrayBalloon -Title $toast.Title -Message $toast.Body -Section $toast.Target
        }
      }
      # A tender toast goes first; the health notice then waits for the next tick instead of replacing it.
      $healthNotice = Get-HealthNoticeInfo -Alerts $scanStatus.alerts
      if ($null -ne $healthNotice -and ($null -eq $toast -or -not $toast.Body)) {
        try {
          $claim = Invoke-RestMethod -Uri "$script:BaseUrl/api/health/notice/claim" -Method Post -TimeoutSec 2
          if ([bool]$claim.claimed) {
            Show-TrayBalloon -Title $healthNotice.Title -Message $healthNotice.Body -Icon ([System.Windows.Forms.ToolTipIcon]::Warning) -Section $healthNotice.Target
          }
        } catch {
          # A slow claim skips this notice; it must not show the server as reconnecting
        }
      }
    }

    if ($isScanning) {
      $pct = if ($null -ne $scanStatus.progressPercent) { [int]$scanStatus.progressPercent } else { 0 }
      $portalLabel = if ($scanStatus.currentPortal) { [string]$scanStatus.currentPortal } else { 'Scanning portals' }
      $script:StatusItem.Text = "Status: Scanning ($pct%) - $portalLabel"
      $script:NotifyIcon.Text = Format-TrayTooltip "Tender Tracker - Scanning ($pct%)"
    } else {
      if (([DateTime]::UtcNow - $script:LastNetworkPollUtc).TotalSeconds -ge 120 -or (-not [string]::IsNullOrWhiteSpace([string]$scanStatus.pausedReason))) {
        $null = Update-NetworkState
      }
      $prefix = if ($script:OwnsServer) { 'Online' } else { 'Attached' }
      $closingCount = $script:LastClosingCount

      if ($script:LastNetworkState -eq 'offline') {
        $script:StatusItem.Text = "Status: $prefix | Network: Offline (paused)"
        $script:NotifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Offline (paused)'
      } elseif ($script:LastNetworkState -eq 'degraded') {
        $script:StatusItem.Text = "Status: $prefix | Network: Slow (heavy paused)"
        $script:NotifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Slow network'
      } elseif ($null -ne $closingCount -and $closingCount -gt 0) {
        $script:StatusItem.Text = "Status: $prefix | $closingCount closing <=48h"
        $script:NotifyIcon.Text = Format-TrayTooltip "Tender Tracker - $prefix ($closingCount closing soon)"
      } else {
        $script:StatusItem.Text = "Status: $prefix"
        $script:NotifyIcon.Text = Format-TrayTooltip "Tender Tracker - $prefix"
      }
    }
  } catch {
    $script:StatusItem.Text = 'Status: Reconnecting...'
    $script:NotifyIcon.Text = Format-TrayTooltip 'Tender Tracker - Reconnecting...'
  }
})
$statusTimer.Start()

$digestTimer = New-Object System.Windows.Forms.Timer
$digestTimer.Interval = 15000
$digestTimer.Add_Tick({
  if ($script:Stopping -or $script:Restarting) { return }
  if ($digestTimer.Interval -ne 900000) {
    $digestTimer.Interval = 900000
  }

  Update-DigestState -Notify
})
$digestTimer.Start()

try {
  $blocked = Show-BlockedState -ScanStatus $script:StartStatus
  if ($StartMinimized) {
    if (-not $blocked) {
      Show-TrayBalloon -Title 'Tender Tracker' -Message 'Running quietly in the Windows system tray.'
    }
  } else {
    Open-StandaloneWindow
  }

  [System.Windows.Forms.Application]::Run()
} finally {
  $script:Stopping = $true
  try { $statusTimer.Stop(); $statusTimer.Dispose() } catch {}
  try { $digestTimer.Stop(); $digestTimer.Dispose() } catch {}
  try { [Microsoft.Win32.SystemEvents]::remove_SessionEnding($sessionEndingHandler) } catch {}
  try {
    $notifyIcon.Visible = $false
    $notifyIcon.Dispose()
  } catch {}
  try { $menu.Dispose() } catch {}
  if ($null -ne $trayIcon -and $trayIcon -ne [System.Drawing.SystemIcons]::Application) {
    try { $trayIcon.Dispose() } catch {}
  }
  Stop-TenderServer
  try { $mutex.ReleaseMutex() } catch {}
  $mutex.Dispose()
}
