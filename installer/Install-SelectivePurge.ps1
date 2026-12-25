# SelectivePurge installer - GPL-3.0-or-later
[CmdletBinding()]
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'SelectivePurge'),
    [switch]$PrepareOnly,
    [switch]$ValidateOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$packageRoot = $PSScriptRoot
$transcriptStarted = $false

function Get-FullPath([string]$Path) {
    $fullPath = [IO.Path]::GetFullPath($Path)
    if ($fullPath.Length -gt [IO.Path]::GetPathRoot($fullPath).Length) {
        return $fullPath.TrimEnd([IO.Path]::DirectorySeparatorChar)
    }
    return $fullPath
}

function Assert-Contained([string]$Root, [string]$Path) {
    $prefix = (Get-FullPath $Root) + [IO.Path]::DirectorySeparatorChar
    if (-not (Get-FullPath $Path).StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'A file path points outside the intended installation folder.'
    }
}

function Assert-NoLinks([string]$Root, [string]$Path) {
    Assert-Contained $Root $Path
    $current = Get-FullPath $Path
    $boundary = Get-FullPath $Root
    while ($true) {
        if (Test-Path -LiteralPath $current) {
            if ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw 'The installation folder contains a link or junction. Choose a regular folder.'
            }
        }
        if ($current -eq $boundary) { break }
        $current = [IO.Path]::GetDirectoryName($current)
    }
}

function Read-Payload {
    $manifestPath = Join-Path $packageRoot 'payload\manifest.json'
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($manifest.schemaVersion -ne 1 -or $manifest.product -ne 'SelectivePurge' -or @($manifest.files).Count -lt 4) {
        throw 'The installer payload manifest is invalid. Extract a fresh installer ZIP.'
    }
    $required = @('patcher.js', 'preload.js', 'renderer.js', 'renderer.css', 'package.json')
    $seen = @{}
    foreach ($file in $manifest.files) {
        if ($file.name -notmatch '^[A-Za-z0-9_.-]+$' -or $seen.ContainsKey($file.name)) {
            throw 'The payload contains an invalid or duplicate file name.'
        }
        $seen[$file.name] = $true
        $source = Join-Path $packageRoot ('payload\dist\' + $file.name)
        if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $file.sha256) {
            throw ('A bundled file failed its integrity check: ' + $file.name + '. Extract a fresh installer ZIP.')
        }
    }
    foreach ($name in $required) {
        if (-not $seen.ContainsKey($name)) { throw ('The payload is missing ' + $name) }
    }
    $clientNames = @($manifest.clientFiles | ForEach-Object name)
    if ($clientNames.Count -ne 2 -or 'Update.cmd' -notin $clientNames -or 'Update-SelectivePurge.ps1' -notin $clientNames) {
        throw 'The updater client manifest is invalid.'
    }
    foreach ($file in $manifest.clientFiles) {
        $source = Join-Path $packageRoot ('client\' + $file.name)
        if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $file.sha256) { throw ('Updater integrity check failed: ' + $file.name) }
    }
    $channel = Get-Content -LiteralPath (Join-Path $packageRoot 'update-channel.json') -Raw | ConvertFrom-Json
    if ($channel.schemaVersion -ne 1 -or $channel.repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' -or $channel.assetName -ne 'SelectivePurge-Easy-Installer.zip') {
        throw 'The bundled update channel is invalid.'
    }
    return $manifest
}

function Get-OfficialInstaller([string]$DownloadDirectory) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $headers = @{ 'User-Agent' = 'SelectivePurge-Installer'; 'Accept' = 'application/vnd.github+json' }
    $downloadUrl = 'https://github.com/Vencord/Installer/releases/latest/download/VencordInstallerCli.exe'
    $expectedHash = ''
    $release = $null
    try {
        $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/Vencord/Installer/releases/latest' -Headers $headers -TimeoutSec 30
    } catch {
        Write-Host 'Release metadata was unavailable; using Vencord''s official latest-download link.'
    }
    if ($null -ne $release) {
        $assets = @($release.assets | Where-Object { $_.name -eq 'VencordInstallerCli.exe' })
        if ($assets.Count -ne 1) { throw 'The official Vencord Windows installer could not be identified.' }
        $asset = $assets[0]
        if ($asset.browser_download_url -notmatch '^https://github\.com/Vencord/Installer/releases/download/[^/]+/VencordInstallerCli\.exe$') {
            throw 'The official installer download address was unexpected.'
        }
        $downloadUrl = $asset.browser_download_url
        if ($asset.PSObject.Properties.Name -contains 'digest' -and [string]$asset.digest -match '^sha256:([a-fA-F0-9]{64})$') {
            $expectedHash = $Matches[1]
        }
    }
    $destination = Join-Path $DownloadDirectory 'VencordInstallerCli.exe'
    $temporary = $destination + '.download'
    Write-Host 'Downloading the official Vencord installer from GitHub...'
    Invoke-WebRequest -UseBasicParsing -Uri $downloadUrl -OutFile $temporary -Headers $headers -TimeoutSec 180
    if ($expectedHash -and (Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash -ne $expectedHash) {
        throw 'The official installer download failed its published SHA-256 check.'
    }
    $stream = [IO.File]::OpenRead($temporary)
    try {
        if ($stream.ReadByte() -ne 0x4D -or $stream.ReadByte() -ne 0x5A) {
            throw 'The download was not a Windows executable.'
        }
    } finally {
        $stream.Dispose()
    }
    Move-Item -LiteralPath $temporary -Destination $destination -Force
    return $destination
}

try {
    Write-Host ''
    Write-Host 'SelectivePurge - easy Windows installation' -ForegroundColor Cyan
    Write-Host 'This installs a custom Vencord build. Installing does not delete any messages.'
    Write-Host ''
    $manifest = Read-Payload
    if ($ValidateOnly) {
        Write-Host ('Payload verified: ' + @($manifest.files).Count + ' files.') -ForegroundColor Green
        exit 0
    }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'This package requires 64-bit Windows.' }
    $root = Get-FullPath $InstallRoot
    if ($root -eq (Get-FullPath ([IO.Path]::GetPathRoot($root)))) { throw 'Do not install into the root of a drive.' }
    $markerPath = Join-Path $root 'selective-purge-install.json'
    Assert-NoLinks $root $markerPath
    if (Test-Path -LiteralPath $root) {
        if (Test-Path -LiteralPath $markerPath) {
            $marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
            if ($marker.product -ne 'SelectivePurge' -or $marker.schemaVersion -ne 1) {
                throw 'This folder is not a recognized SelectivePurge installation.'
            }
        } elseif (@(Get-ChildItem -LiteralPath $root -Force).Count -gt 0) {
            throw 'The selected folder already contains unrelated files. Choose an empty folder.'
        }
    }
    $timestamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $logs = Join-Path $root 'logs'
    $downloads = Join-Path $root 'downloads'
    $backupRoot = Join-Path $root 'backups'
    $stageRoot = Join-Path $root ('staging\' + [Guid]::NewGuid().ToString('N'))
    $stageDist = Join-Path $stageRoot 'dist'
    $activeDist = Join-Path $root 'dist'
    $updaterDirectory = Join-Path $root 'updater'
    $channelPath = Join-Path $root 'update-channel.json'
    foreach ($directory in @($logs, $downloads, $backupRoot, $stageDist, $activeDist, $updaterDirectory, $channelPath, (Join-Path $root 'Update.cmd'))) {
        Assert-NoLinks $root $directory
    }
    if (Test-Path -LiteralPath $channelPath) {
        $existingChannel = Get-Content -LiteralPath $channelPath -Raw | ConvertFrom-Json
        $bundledChannel = Get-Content -LiteralPath (Join-Path $packageRoot 'update-channel.json') -Raw | ConvertFrom-Json
        if ($existingChannel.repository -ne $bundledChannel.repository) { throw 'This installation uses a different update repository. Its update channel was not changed.' }
    }
    foreach ($directory in @($root, $logs, $downloads, $backupRoot, $stageDist)) {
        New-Item -ItemType Directory -Path $directory -Force | Out-Null
    }
    @{ product = 'SelectivePurge'; schemaVersion = 1 } | ConvertTo-Json | Set-Content -LiteralPath $markerPath -Encoding UTF8
    Start-Transcript -LiteralPath (Join-Path $logs ('install-' + $timestamp + '.txt')) | Out-Null
    $transcriptStarted = $true
    Write-Host ('Permanent installation folder: ' + $root)
    Write-Host 'Checking and copying the bundled Vencord build...'
    foreach ($file in $manifest.files) {
        $source = Join-Path $packageRoot ('payload\dist\' + $file.name)
        $destination = Join-Path $stageDist $file.name
        Assert-Contained $root $destination
        Copy-Item -LiteralPath $source -Destination $destination
        if ((Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -ne $file.sha256) {
            throw ('The staged file failed verification: ' + $file.name)
        }
    }
    if (-not $PrepareOnly) {
        while (@(Get-Process -Name Discord, DiscordPTB, DiscordCanary, DiscordDevelopment -ErrorAction SilentlyContinue).Count -gt 0) {
            Write-Host 'Please quit Discord from its tray icon near the Windows clock.' -ForegroundColor Yellow
            $answer = Read-Host 'Press Enter once Discord is closed, or type Q to cancel'
            if ($answer -eq 'q') { throw 'Installation cancelled before changing the active build.' }
        }
    }
    $previousBuild = $null
    if (Test-Path -LiteralPath $activeDist) {
        $previousBuild = Join-Path $backupRoot ('dist-' + $timestamp)
        Assert-NoLinks $root $activeDist
        Assert-NoLinks $root $previousBuild
        Move-Item -LiteralPath $activeDist -Destination $previousBuild
    }
    try {
        Assert-NoLinks $root $activeDist
        Assert-NoLinks $root $stageDist
        Move-Item -LiteralPath $stageDist -Destination $activeDist
    } catch {
        if ($previousBuild -and -not (Test-Path -LiteralPath $activeDist)) {
            Move-Item -LiteralPath $previousBuild -Destination $activeDist
        }
        throw
    }
    Copy-Item -LiteralPath (Join-Path $packageRoot 'payload\manifest.json') -Destination (Join-Path $root 'build-manifest.json') -Force
    if (Test-Path -LiteralPath $updaterDirectory) {
        Copy-Item -LiteralPath $updaterDirectory -Destination (Join-Path $backupRoot ('updater-' + $timestamp)) -Recurse
    }
    New-Item -ItemType Directory -Path $updaterDirectory -Force | Out-Null
    foreach ($file in $manifest.clientFiles) {
        $destination = if ($file.name -eq 'Update.cmd') { Join-Path $root 'Update.cmd' } else { Join-Path $updaterDirectory $file.name }
        Assert-NoLinks $root $destination
        Copy-Item -LiteralPath (Join-Path $packageRoot ('client\' + $file.name)) -Destination $destination -Force
    }
    if (-not (Test-Path -LiteralPath $channelPath)) {
        Copy-Item -LiteralPath (Join-Path $packageRoot 'update-channel.json') -Destination $channelPath
    }
    if ($PrepareOnly) {
        Write-Host 'Prepared successfully. Discord was not patched and nothing was downloaded.' -ForegroundColor Green
        exit 0
    }
    Write-Host ''
    Write-Host 'The custom build is ready. The next step opens Vencord''s official terminal installer.'
    Write-Host 'Choose your usual Discord installation in its prompts.'
    $answer = Read-Host 'Press Enter to continue, or type Q to leave the build prepared without patching Discord'
    if ($answer -eq 'q') {
        Write-Host 'Build prepared. Run Install.cmd again when you want to finish.'
        exit 0
    }
    $installer = Get-OfficialInstaller $downloads
    $priorDataDir = [Environment]::GetEnvironmentVariable('VENCORD_USER_DATA_DIR', 'Process')
    $priorDevInstall = [Environment]::GetEnvironmentVariable('VENCORD_DEV_INSTALL', 'Process')
    try {
        $env:VENCORD_USER_DATA_DIR = $root
        $env:VENCORD_DEV_INSTALL = '1'
        & $installer --install
        if ($LASTEXITCODE -ne 0) { throw ('The official installer exited with code ' + $LASTEXITCODE + '. Read its output above.') }
    } finally {
        [Environment]::SetEnvironmentVariable('VENCORD_USER_DATA_DIR', $priorDataDir, 'Process')
        [Environment]::SetEnvironmentVariable('VENCORD_DEV_INSTALL', $priorDevInstall, 'Process')
    }
    Write-Host ''
    Write-Host 'Installer finished. Open Discord, then Settings > Vencord > Plugins.' -ForegroundColor Green
    Write-Host 'Search for SelectivePurge and enable it. Use its settings button to open the panel.'
    Write-Host 'Keep the permanent installation folder; Discord loads its build from there.'
    try {
        $programs = [Environment]::GetFolderPath('Programs')
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut((Join-Path $programs 'Update SelectivePurge.lnk'))
        $shortcut.TargetPath = Join-Path $root 'Update.cmd'
        $shortcut.WorkingDirectory = $root
        $shortcut.Description = 'Check the configured GitHub releases for SelectivePurge updates'
        $shortcut.Save()
        Write-Host 'For future updates, open Update SelectivePurge from the Start menu.'
    } catch {
        Write-Host ('Could not create a Start menu shortcut. To update, double-click ' + (Join-Path $root 'Update.cmd'))
    }
    Write-Host ('Logs: ' + $logs)
} catch {
    Write-Host ''
    Write-Host ('Installation stopped: ' + $_.Exception.Message) -ForegroundColor Red
    if ($transcriptStarted) { Write-Host ('The log is saved in ' + $logs) }
    exit 1
} finally {
    if ($transcriptStarted) { Stop-Transcript | Out-Null }
}
