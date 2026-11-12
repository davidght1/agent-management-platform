# Installs only the exact private QA artifact. Evidence contains no command lines,
# environment values, window titles, profiles, credentials or arbitrary logs.
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [Parameter(Mandatory = $true)][string]$InstallDirectory,
  [Parameter(Mandatory = $true)][string]$EvidencePath,
  [ValidateRange(180, 600)][int]$TimeoutSeconds = 480,
  [ValidateRange(5, 30)][int]$PollSeconds = 15
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Installer acceptance must run on Windows.' }
$installerPath = [IO.Path]::GetFullPath($Installer)
$installPath = [IO.Path]::GetFullPath($InstallDirectory)
$evidenceFile = [IO.Path]::GetFullPath($EvidencePath)
$qaRoot = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\') + '\'
if (-not $installPath.StartsWith($qaRoot, [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($installPath) -ne 'agent-office-installed' -or -not $evidenceFile.StartsWith($qaRoot, [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($evidenceFile) -ne 'installer-diagnostics.json') {
  throw 'Installer diagnostics require the runner-owned QA installation and evidence locations.'
}
if (-not (Test-Path -LiteralPath $installerPath -PathType Leaf)) { throw 'The exact QA installer is missing.' }
New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($evidenceFile)) -Force | Out-Null
$installerHash = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant()
$timer = [Diagnostics.Stopwatch]::StartNew()
$owned = @{}
$installation = $null
$exitCode = $null
$evidence = [ordered]@{
  schemaVersion = 1
  platform = 'windows-x64'
  startedAt = [DateTime]::UtcNow.ToString('o')
  installerSha256 = $installerHash
  installerBytes = (Get-Item -LiteralPath $installerPath).Length
  installerSourceCommit = $env:AMP_DESKTOP_INSTALLER_SOURCE_COMMIT
  validationCommit = $env:GITHUB_SHA
  sourceArtifactRunId = $env:AMP_DESKTOP_INSTALLER_SOURCE_RUN
  sourceArtifactId = $env:AMP_DESKTOP_INSTALLER_SOURCE_ARTIFACT
  silentCurrentUser = $true
  timeoutSeconds = $TimeoutSeconds
  legacyTimeoutSeconds = 180
  legacyTimeoutExceeded = $false
  outcome = 'starting'
  samples = [Collections.Generic.List[object]]::new()
  cleanup = [Collections.Generic.List[object]]::new()
  rootCause = 'unknown; process and installation-phase observations only'
}
function Save-Evidence {
  $evidence.elapsedSeconds = [Math]::Round($timer.Elapsed.TotalSeconds, 1)
  $evidence.legacyTimeoutExceeded = $timer.Elapsed.TotalSeconds -ge $evidence.legacyTimeoutSeconds
  $temporary = $evidenceFile + '.tmp'
  $evidence | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $temporary -Encoding utf8
  Move-Item -LiteralPath $temporary -Destination $evidenceFile -Force
}
function Get-ProcessIdentity($item) {
  return [string]$item.ProcessId + ':' + $item.CreationDate.ToUniversalTime().Ticks
}
function Capture-InstallerSample {
  # Read metadata only. Never collect Win32_Process.CommandLine.
  $all = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath -OperationTimeoutSec 5)
  $live = @{}
  foreach ($item in $all) { if ($null -ne $item.CreationDate) { $live[[int]$item.ProcessId] = $item } }
  $changed = $true
  while ($changed) {
    $changed = $false
    foreach ($item in $all) {
      if ($null -eq $item.CreationDate) { continue }
      $identity = Get-ProcessIdentity $item
      if ($owned.ContainsKey($identity)) { continue }
      $parent = $live[[int]$item.ParentProcessId]
      if ($null -eq $parent -or -not $owned.ContainsKey((Get-ProcessIdentity $parent)) -or $item.CreationDate -lt $parent.CreationDate) { continue }
      if ($owned.Count -ge 64) { throw 'Installer descendant diagnostics exceeded the bounded process limit.' }
      try {
        $handle = Get-Process -Id $item.ProcessId -ErrorAction Stop
        $null = $handle.Handle
        # Hold this exact kernel process handle, rather than trusting a recycled PID.
        if ([Math]::Abs(($handle.StartTime.ToUniversalTime() - $item.CreationDate.ToUniversalTime()).TotalMilliseconds) -gt 1) { $handle.Dispose(); continue }
        $owned[$identity] = @{ handle = $handle; pid = [int]$item.ProcessId; parentPid = [int]$item.ParentProcessId; created = $item.CreationDate.ToUniversalTime().ToString('o'); root = $false }
        $changed = $true
      } catch { # A short-lived child can exit between the metadata and handle reads.
      }
    }
  }
  $processes = @()
  foreach ($entry in $owned.Values) {
    $handle = $entry.handle
    $handle.Refresh()
    if ($handle.HasExited) { continue }
    $processes += [ordered]@{
      pid = $entry.pid; parentPid = $entry.parentPid; createdAt = $entry.created
      role = $(if ($entry.root) { 'installer' } else { 'verified-installer-descendant' })
      cpuMilliseconds = [Math]::Round($handle.TotalProcessorTime.TotalMilliseconds)
      workingSetBytes = $handle.WorkingSet64
      hasWindow = $handle.MainWindowHandle -ne [IntPtr]::Zero
    }
  }
  $files = [ordered]@{}
  foreach ($relative in @('agent-office.exe', 'resources/app/dist/main.cjs', 'resources/web/index.html', 'resources/app/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe', 'resources/app/node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe')) {
    $file = Join-Path $installPath $relative
    $exists = Test-Path -LiteralPath $file -PathType Leaf
    $files[$relative] = @{ exists = $exists; bytes = $(if ($exists) { (Get-Item -LiteralPath $file).Length } else { $null }) }
  }
  $phase = 'waiting-for-install-directory'
  if (Test-Path -LiteralPath $installPath -PathType Container) { $phase = 'install-directory-present' }
  if ($files['agent-office.exe'].exists) { $phase = 'application-executable-present' }
  if ($files['resources/app/dist/main.cjs'].exists -and $files['resources/web/index.html'].exists) { $phase = 'application-resources-present' }
  if ($files.Values.Where({ -not $_.exists }).Count -eq 0) { $phase = 'application-and-native-files-present' }
  $sample = [ordered]@{ elapsedSeconds = [Math]::Round($timer.Elapsed.TotalSeconds, 1); phase = $phase; rootExited = $installation.HasExited; processes = $processes; files = $files }
  $evidence.samples.Add($sample)
  Save-Evidence
  Write-Host ('Installer observation: elapsed={0}s phase={1} ownedProcesses={2} rootExited={3}' -f $sample.elapsedSeconds, $phase, $processes.Count, $sample.rootExited)
  return $processes.Count
}
function Stop-OwnedInstallerProcesses {
  # No process-name matching or unverified PID-tree kill. Handles were captured
  # from the launched installer and ancestry verified while each parent was live.
  $cleanupTimer = [Diagnostics.Stopwatch]::StartNew()
  foreach ($entry in @($owned.Values | Sort-Object created -Descending)) {
    try {
      $handle = $entry.handle
      if (-not $handle.HasExited) {
        $handle.Kill()
        $remainingCleanup = [Math]::Max(0, 15000 - $cleanupTimer.ElapsedMilliseconds)
        $exited = $handle.WaitForExit([int][Math]::Min(500, $remainingCleanup))
        $evidence.cleanup.Add(@{ pid = $entry.pid; requestedStop = $true; exited = $exited })
      }
    } catch { $evidence.cleanup.Add(@{ pid = $entry.pid; requestedStop = $false; error = 'Owned process could not be stopped.' }) }
  }
}
try {
  Save-Evidence
  # NSIS /D must remain last and unquoted: it consumes the command-line remainder.
  $installation = Start-Process -FilePath $installerPath -ArgumentList "/S /currentuser /D=$installPath" -PassThru
  $null = $installation.Handle
  # The handle returned by our exact Start-Process is owned immediately, even if
  # later CIM diagnostics fail. Retain it for bounded cleanup and disposal.
  $launchedIdentity = 'launched:' + $installation.Id
  $rootEntry = @{ handle = $installation; pid = $installation.Id; parentPid = $null; created = [DateTime]::UtcNow.ToString('o'); root = $true }
  $owned[$launchedIdentity] = $rootEntry
  $rootEntry.created = $installation.StartTime.ToUniversalTime().ToString('o')
  $evidence.installerPid = $installation.Id
  $root = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $($installation.Id)" -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath -OperationTimeoutSec 5
  if ($null -eq $root -or -not [StringComparer]::OrdinalIgnoreCase.Equals($root.ExecutablePath, $installerPath) -or [Math]::Abs(($installation.StartTime.ToUniversalTime() - $root.CreationDate.ToUniversalTime()).TotalMilliseconds) -gt 1) {
    throw 'The launched installer process identity could not be verified.'
  }
  $owned.Remove($launchedIdentity)
  $rootEntry.parentPid = [int]$root.ParentProcessId
  $rootEntry.created = $root.CreationDate.ToUniversalTime().ToString('o')
  $owned[(Get-ProcessIdentity $root)] = $rootEntry
  $evidence.outcome = 'running'
  do {
    $running = Capture-InstallerSample
    if ($installation.HasExited -and $running -eq 0) { break }
    $remaining = $TimeoutSeconds * 1000 - $timer.ElapsedMilliseconds
    if ($remaining -le 0) { $evidence.outcome = 'timed-out'; throw "The Windows installer exceeded its bounded acceptance window ($TimeoutSeconds seconds); inspect installer-diagnostics.json." }
    $wait = [Math]::Min($PollSeconds * 1000, $remaining)
    if (-not $installation.HasExited) { $null = $installation.WaitForExit([int]$wait) }
    else { Start-Sleep -Milliseconds $wait }
  } while ($true)
  $exitCode = $installation.ExitCode
  $evidence.installerExitCode = $exitCode
  if ($exitCode -ne 0) { $evidence.outcome = 'nonzero-exit'; throw 'The Windows installer returned a nonzero exit code; inspect installer-diagnostics.json.' }
  if (-not (Test-Path -LiteralPath (Join-Path $installPath 'agent-office.exe') -PathType Leaf)) { $evidence.outcome = 'missing-executable'; throw 'The completed installer did not produce its requested executable.' }
  $evidence.outcome = 'installed'
  $evidence.finishedAt = [DateTime]::UtcNow.ToString('o')
} catch {
  if ($evidence.outcome -in @('starting', 'running')) { $evidence.outcome = 'diagnostic-or-launch-failure' }
  $evidence.failure = 'Installer acceptance failed; this bounded diagnostic does not establish the root cause.'
  Stop-OwnedInstallerProcesses
  throw
} finally {
  Save-Evidence
  foreach ($entry in $owned.Values) { $entry.handle.Dispose() }
}
return @{ ExitCode = $exitCode; InstallerSha256 = $installerHash; DiagnosticsPath = $evidenceFile }
