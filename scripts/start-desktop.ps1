[CmdletBinding()]
param(
    [switch]$NoShortcut
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$officeRepository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$officeData = Join-Path $env:LOCALAPPDATA 'AgentOffice'
$officeToolchain = Join-Path $officeData 'toolchain'
$officeNode = $null
$officeNpm = $null
$officeMutex = $null
$officeHasMutex = $false
$officeExitCode = 0
$officeOriginalPath = $env:PATH

function Test-OfficeNode {
    param([string]$NodePath, [string]$NpmPath)
    if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf) -or -not (Test-Path -LiteralPath $NpmPath -PathType Leaf)) {
        return $false
    }
    try {
        $nodeVersion = & $NodePath -p 'process.versions.node' 2>$null
        if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^24\.') { return $false }
        $npmVersion = & $NodePath $NpmPath --version 2>$null
        return $LASTEXITCODE -eq 0 -and $npmVersion -match '^\d+\.' -and [int]($npmVersion.Split('.')[0]) -ge 11
    }
    catch { return $false }
}

function Install-OfficeNode {
    $processor = $env:PROCESSOR_ARCHITECTURE
    if ($env:PROCESSOR_ARCHITEW6432) { $processor = $env:PROCESSOR_ARCHITEW6432 }
    switch ($processor.ToUpperInvariant()) {
        'AMD64' { $architecture = 'x64' }
        'ARM64' { $architecture = 'arm64' }
        default { throw 'Agent Office requires 64-bit Windows (x64 or ARM64).' }
    }
    New-Item -ItemType Directory -Path $officeToolchain -Force | Out-Null
    $marker = Join-Path $officeToolchain "node24-$architecture.txt"
    if (Test-Path -LiteralPath $marker -PathType Leaf) {
        $cachedName = (Get-Content -LiteralPath $marker -Raw).Trim()
        if ($cachedName -match "^node-v24\.\d+\.\d+-win-$architecture`$") {
            $cachedDirectory = Join-Path $officeToolchain $cachedName
            $cachedNode = Join-Path $cachedDirectory 'node.exe'
            $cachedNpm = Join-Path $cachedDirectory 'node_modules\npm\bin\npm-cli.js'
            if (Test-OfficeNode $cachedNode $cachedNpm) {
                return @{ Node = $cachedNode; Npm = $cachedNpm }
            }
        }
    }

    Write-Host 'Downloading official portable Node.js 24. No administrator rights are needed.'
    $downloadDirectory = Join-Path $officeToolchain ([Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $downloadDirectory | Out-Null
    try {
        $manifestPath = Join-Path $downloadDirectory 'SHASUMS256.txt'
        Invoke-WebRequest -UseBasicParsing -Uri 'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt' -OutFile $manifestPath
        $manifest = Get-Content -LiteralPath $manifestPath -Raw
        $entry = [regex]::Match($manifest, "(?m)^([a-fA-F0-9]{64})\s+(node-v(24\.\d+\.\d+)-win-$architecture\.zip)\s*`$")
        if (-not $entry.Success) { throw 'The official Node.js checksum list did not contain the expected Windows archive.' }
        $archiveName = $entry.Groups[2].Value
        $nodeVersion = $entry.Groups[3].Value
        $archivePath = Join-Path $downloadDirectory $archiveName
        Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v$nodeVersion/$archiveName" -OutFile $archivePath
        $actualHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash
        if ($actualHash -ne $entry.Groups[1].Value) { throw 'Node.js checksum verification failed. The archive will not be extracted or run.' }
        Write-Host 'Node.js SHA-256 checksum verified.'
        $extractDirectory = Join-Path $downloadDirectory 'extracted'
        Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDirectory
        $directoryName = $archiveName.Substring(0, $archiveName.Length - 4)
        $extractedNode = Join-Path $extractDirectory $directoryName
        if (-not (Test-OfficeNode (Join-Path $extractedNode 'node.exe') (Join-Path $extractedNode 'node_modules\npm\bin\npm-cli.js'))) {
            throw 'The downloaded Node.js toolchain failed its version check.'
        }
        $installedDirectory = Join-Path $officeToolchain $directoryName
        if (Test-Path -LiteralPath $installedDirectory) { Remove-Item -LiteralPath $installedDirectory -Recurse -Force }
        Move-Item -LiteralPath $extractedNode -Destination $installedDirectory
        Set-Content -LiteralPath $marker -Value $directoryName -Encoding Ascii
        return @{
            Node = Join-Path $installedDirectory 'node.exe'
            Npm = Join-Path $installedDirectory 'node_modules\npm\bin\npm-cli.js'
        }
    }
    finally {
        if (Test-Path -LiteralPath $downloadDirectory) { Remove-Item -LiteralPath $downloadDirectory -Recurse -Force }
    }
}

function Invoke-OfficeNpm {
    param([string[]]$Arguments)
    & $officeNode $officeNpm @Arguments
    if ($LASTEXITCODE -ne 0) { throw "npm $($Arguments -join ' ') failed (exit $LASTEXITCODE)." }
}

try {
    if (-not (Test-Path -LiteralPath (Join-Path $officeRepository 'package-lock.json') -PathType Leaf)) {
        throw 'Extract the complete GitHub ZIP before opening Launch-Agent-Office.cmd.'
    }
    New-Item -ItemType Directory -Path $officeData -Force | Out-Null
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { $repositoryHash = ([BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($officeRepository.ToLowerInvariant())))).Replace('-', '').Substring(0, 16) }
    finally { $hasher.Dispose() }
    $officeMutex = [Threading.Mutex]::new($false, "Local\AgentOffice-$repositoryHash")
    try { $officeHasMutex = $officeMutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $officeHasMutex = $true }
    if (-not $officeHasMutex) { throw 'Agent Office is already starting or running from this folder. Use its existing window.' }

    $systemNode = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($null -ne $systemNode) {
        $systemNpm = Join-Path (Split-Path -Parent $systemNode.Source) 'node_modules\npm\bin\npm-cli.js'
        if (Test-OfficeNode $systemNode.Source $systemNpm) {
            $officeNode = $systemNode.Source
            $officeNpm = $systemNpm
        }
    }
    if ($null -eq $officeNode) {
        $portable = Install-OfficeNode
        $officeNode = $portable.Node
        $officeNpm = $portable.Npm
    }
    # PATH changes apply only to this launcher and the child processes it starts.
    $env:PATH = "$(Split-Path -Parent $officeNode);$officeOriginalPath"
    Push-Location -LiteralPath $officeRepository
    try {
        $installStamp = Join-Path $officeData "dependencies-$repositoryHash.sha256"
        $lockHash = (Get-FileHash -LiteralPath 'package-lock.json' -Algorithm SHA256).Hash
        $installedHash = ''
        if (Test-Path -LiteralPath $installStamp -PathType Leaf) { $installedHash = (Get-Content -LiteralPath $installStamp -Raw).Trim() }
        if ($installedHash -ne $lockHash -or -not (Test-Path -LiteralPath 'node_modules\.package-lock.json') -or -not (Test-Path -LiteralPath 'node_modules\.bin\electron.cmd')) {
            Write-Host 'Installing the exact dependencies recorded in package-lock.json...'
            Invoke-OfficeNpm -Arguments @('ci', '--no-audit', '--no-fund')
            Set-Content -LiteralPath $installStamp -Value $lockHash -Encoding Ascii
        }
        Write-Host 'Building Agent Office...'
        Invoke-OfficeNpm -Arguments @('run', 'desktop:build')
        if (-not $NoShortcut) {
            try {
                $desktopDirectory = [Environment]::GetFolderPath('DesktopDirectory')
                if ($desktopDirectory) {
                    $shell = New-Object -ComObject WScript.Shell
                    $shortcut = $shell.CreateShortcut((Join-Path $desktopDirectory 'Agent Office.lnk'))
                    $shortcut.TargetPath = Join-Path $officeRepository 'Launch-Agent-Office.cmd'
                    $shortcut.WorkingDirectory = $officeRepository
                    $shortcut.IconLocation = (Join-Path $officeRepository 'assets\desktop\icon.ico') + ',0'
                    $shortcut.Description = 'Open your local Agent Office'
                    $shortcut.Save()
                }
            }
            catch { Write-Warning 'The desktop shortcut could not be created. You can still use Launch-Agent-Office.cmd.' }
        }
        Write-Host 'Opening Agent Office. Keep this window open while the app runs.'
        Invoke-OfficeNpm -Arguments @('run', 'desktop:start')
    }
    finally { Pop-Location }
}
catch {
    [Console]::Error.WriteLine("Agent Office: $($_.Exception.Message)")
    $officeExitCode = 1
}
finally {
    $env:PATH = $officeOriginalPath
    if ($officeHasMutex) { $officeMutex.ReleaseMutex() }
    if ($null -ne $officeMutex) { $officeMutex.Dispose() }
}
exit $officeExitCode
