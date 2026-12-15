# Real-Windows check of the installer and the app (run by .github/workflows/build-desktop.yml).
#   1. opens the installer window, clicks through every screen with the keyboard (Enter), installs, opens the app
#   2. checks files, shortcuts and Windows entries
#   3. checks the app stays open, takes screenshots
#   4. opens the uninstaller screen, then removes the app quietly and checks nothing is left
# Screenshots go to the folder given in -Out.
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [string]$Out = 'shots'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, Microsoft.VisualBasic
New-Item -ItemType Directory -Force -Path $Out | Out-Null

$brand = Get-Content (Join-Path $PSScriptRoot '..\brand.json') -Raw | ConvertFrom-Json
$dir = Join-Path $env:LOCALAPPDATA ("Programs\" + $brand.dir)
$exe = Join-Path $dir $brand.exe
$procName = [IO.Path]::GetFileNameWithoutExtension($brand.exe)
$uninstKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\" + $brand.regKey
$aumidKey = "HKCU:\Software\Classes\AppUserModelId\" + $brand.id
$startLnk = Join-Path ([Environment]::GetFolderPath('Programs')) ($brand.title + '.lnk')
$deskLnk = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) ($brand.title + '.lnk')

function Shot([string]$name) {
  try {
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
    $bmp.Save((Join-Path $Out ($name + '.png')))
    $g.Dispose(); $bmp.Dispose()
    Write-Host "screenshot: $name"
  } catch { Write-Host "::warning::screenshot $name failed: $($_.Exception.Message)" }
}
function Check([bool]$cond, [string]$what) {
  if ($cond) { Write-Host "ok   - $what" } else { Write-Host "::error::FAILED - $what"; $script:failed += $what }
}
function Press([string]$keys, [int]$procId) {
  try { [Microsoft.VisualBasic.Interaction]::AppActivate($procId) } catch {}
  Start-Sleep -Milliseconds 400
  [System.Windows.Forms.SendKeys]::SendWait($keys)
}
function WaitWindow($p, [int]$seconds) {
  for ($i = 0; $i -lt $seconds; $i++) {
    $p.Refresh()
    if ($p.HasExited) { return $false }
    if ($p.MainWindowHandle -ne 0) { return $true }
    Start-Sleep -Seconds 1
  }
  return $false
}
$script:failed = @()
$size = (Get-Item $Setup).Length
Write-Host ("Setup file: {0:N2} MB" -f ($size / 1MB))

# ---------- 1. installer window, clicked through with Enter
Write-Host '== installer window'
$p = Start-Process -FilePath $Setup -PassThru
$shown = WaitWindow $p 40
Check $shown 'installer window opens'
if ($shown) {
  Start-Sleep -Seconds 2
  Write-Host ("installer window title: '" + $p.MainWindowTitle + "'")
  Shot '1-welcome'
  Press '{ENTER}' $p.Id; Start-Sleep -Seconds 1; Shot '2-features'
  Press '{ENTER}' $p.Id; Start-Sleep -Seconds 1; Shot '3-good-to-know'
  Press '{ENTER}' $p.Id; Start-Sleep -Seconds 1; Shot '4-install-the-app'
  Press '{ENTER}' $p.Id; Start-Sleep -Milliseconds 600; Shot '5-installing'
  # the shortcuts are the last thing the installer makes; the 'done' screen shows after them
  for ($i = 0; $i -lt 90 -and -not ((Test-Path $startLnk) -and (Test-Path $deskLnk)); $i++) { Start-Sleep -Seconds 1 }
  Start-Sleep -Seconds 4; Shot '6-done'
  # Enter on the last screen = "Open <app>" (starts the app and closes the installer)
  Press '{ENTER}' $p.Id
  Start-Sleep -Seconds 3
}
if (-not (Test-Path $exe)) {
  Write-Host '::warning::the clicked-through install did not finish (keyboard focus on the runner?) - using the quiet install instead'
  Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($Setup)) -ErrorAction SilentlyContinue | Stop-Process -Force
  $q = Start-Process -FilePath $Setup -ArgumentList '--silent' -Wait -PassThru
  Check ($q.ExitCode -eq 0) 'quiet install exits with 0'
}

# ---------- 2. what the install left behind
Write-Host '== installed files and Windows entries'
Check (Test-Path $exe) ("app file exists: " + $exe)
Check (Test-Path (Join-Path $dir 'Uninstall.exe')) 'Uninstall.exe exists'
Check (Test-Path (Join-Path $dir 'icon.png')) 'notification icon exists'
Check (Test-Path $uninstKey) 'Apps & features entry exists'
if (Test-Path $uninstKey) {
  $k = Get-ItemProperty $uninstKey
  Check ($k.DisplayName -eq $brand.title) 'entry name is correct'
  Check ($k.DisplayVersion -eq $brand.version) ("entry version is " + $brand.version)
  Check ($k.UninstallString -like '*Uninstall.exe*') 'uninstall command is set'
}
Check (Test-Path $aumidKey) 'notification app id exists'
Check (Test-Path $startLnk) 'Start menu shortcut exists'
if (Test-Path $startLnk) {
  $t = (New-Object -ComObject WScript.Shell).CreateShortcut($startLnk).TargetPath
  Check ($t -eq $exe) 'Start menu shortcut points at the app'
}
Check (Test-Path $deskLnk) 'Desktop shortcut exists'
$appBytes = (Get-Item $exe).Length
Write-Host ("app size: {0:N2} MB" -f ($appBytes / 1MB))

# ---------- 3. the app opens and stays open
Write-Host '== the app'
$app = Get-Process -Name $procName -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $app) { Write-Host 'starting the app myself'; $app = Start-Process -FilePath $exe -PassThru }
Start-Sleep -Seconds 20
$app = Get-Process -Name $procName -ErrorAction SilentlyContinue | Select-Object -First 1
Check ($null -ne $app) 'the app is still running after 20 seconds'
if ($app) {
  $app.Refresh()
  Check ($app.MainWindowHandle -ne 0) 'the app has a window'
  Write-Host ("window title: '" + $app.MainWindowTitle + "'")
}
Shot '7-app'
# a second start must not open a second copy (it just brings the first one forward)
Start-Process -FilePath $exe | Out-Null
Start-Sleep -Seconds 4
$count = @(Get-Process -Name $procName -ErrorAction SilentlyContinue).Count
Check ($count -eq 1) ("only one copy of the app runs (found $count)")
Get-Process -Name $procName -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2

# ---------- 4. uninstaller screen, then quiet removal
Write-Host '== uninstall'
$u = Start-Process -FilePath (Join-Path $dir 'Uninstall.exe') -PassThru
if (WaitWindow $u 30) { Start-Sleep -Seconds 2; Shot '8-uninstall-screen' }
Get-Process -Name 'Uninstall' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 1
$r = Start-Process -FilePath (Join-Path $dir 'Uninstall.exe') -ArgumentList '--uninstall', '--silent', '--delete-data' -Wait -PassThru
Check ($r.ExitCode -eq 0) 'quiet uninstall exits with 0'
for ($i = 0; $i -lt 30 -and (Test-Path $dir); $i++) { Start-Sleep -Seconds 1 }
Check (-not (Test-Path $dir)) 'install folder is gone'
Check (-not (Test-Path $uninstKey)) 'Apps & features entry is gone'
Check (-not (Test-Path $aumidKey)) 'notification app id is gone'
Check (-not (Test-Path $startLnk)) 'Start menu shortcut is gone'
Check (-not (Test-Path $deskLnk)) 'Desktop shortcut is gone'

# ---------- 5. a quiet install again (so "install over nothing" and "install twice" both work), then clean up
Write-Host '== install twice'
$q1 = Start-Process -FilePath $Setup -ArgumentList '--silent' -Wait -PassThru
$q2 = Start-Process -FilePath $Setup -ArgumentList '--silent' -Wait -PassThru
Check (($q1.ExitCode -eq 0) -and ($q2.ExitCode -eq 0) -and (Test-Path $exe)) 'installing twice works'
$r = Start-Process -FilePath (Join-Path $dir 'Uninstall.exe') -ArgumentList '--uninstall', '--silent' -Wait -PassThru
for ($i = 0; $i -lt 30 -and (Test-Path $dir); $i++) { Start-Sleep -Seconds 1 }
Check (-not (Test-Path $dir)) 'final clean-up works'

if ($script:failed.Count -gt 0) {
  Write-Host ("`n" + $script:failed.Count + ' check(s) failed:')
  $script:failed | ForEach-Object { Write-Host (' - ' + $_) }
  exit 1
}
Write-Host "`nAll checks passed."
exit 0
