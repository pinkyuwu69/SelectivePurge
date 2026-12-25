# SelectivePurge updater - GPL-3.0-or-later
[CmdletBinding()]
param(
    [string]$InstallRoot = (Split-Path -Parent $PSScriptRoot),
    [switch]$CheckOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$updaterVersion = 1
$transcriptStarted = $false

function Get-FullPath([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.Length -gt [IO.Path]::GetPathRoot($full).Length) { return $full.TrimEnd('\') }
    return $full
}

function Assert-Contained([string]$Root, [string]$Path) {
    if (-not (Get-FullPath $Path).StartsWith((Get-FullPath $Root) + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'A file path points outside the installation folder.'
    }
}

function Assert-NoLinks([string]$Root, [string]$Path) {
    Assert-Contained $Root $Path
    $current = Get-FullPath $Path
    $boundary = Get-FullPath $Root
    while ($true) {
        if ((Test-Path -LiteralPath $current) -and ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'An installation path is a link or junction. Update stopped.'
        }
        if ($current -eq $boundary) { break }
        $current = [IO.Path]::GetDirectoryName($current)
    }
}

function Convert-ReleaseVersion([string]$Text) {
    if ($Text -notmatch '^v?(\d+\.\d+\.\d+)$') { throw 'Release versions must use the form 1.2.3.' }
    return [version]$Matches[1]
}

function Get-ReleaseAsset($Release, [string]$Repository, [string]$Name) {
    if ($Release.draft -or $Release.prerelease) { throw 'The update is not a stable published release.' }
    $version = Convert-ReleaseVersion $Release.tag_name
    $assets = @($Release.assets | Where-Object { $_.name -eq $Name })
    if ($assets.Count -ne 1) { throw 'The latest release does not contain the expected installer ZIP.' }
    $asset = $assets[0]
    $prefix = 'https://github.com/' + $Repository + '/releases/download/'
    $uri = [uri]$asset.browser_download_url
    if (-not $asset.browser_download_url.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        $uri.Scheme -ne 'https' -or $uri.Host -ne 'github.com' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or
        -not $asset.browser_download_url.EndsWith('/' + $Name, [StringComparison]::Ordinal)) {
        throw 'The update download address is outside the configured release repository.'
    }
    if (-not ($asset.PSObject.Properties.Name -contains 'digest') -or [string]$asset.digest -notmatch '^sha256:([a-fA-F0-9]{64})$') {
        throw 'GitHub has not provided a SHA-256 digest for this asset. Try again after the release upload finishes.'
    }
    $digest = $Matches[1]
    if ([long]$asset.size -le 0 -or [long]$asset.size -gt 67108864) { throw 'The update ZIP is unexpectedly large or empty.' }
    return @{ Version = $version; Url = $asset.browser_download_url; Hash = $digest; Bytes = [long]$asset.size }
}

function Expand-CheckedArchive([string]$ZipPath, [string]$Destination) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        if ($archive.Entries.Count -gt 5000) { throw 'The update ZIP contains too many entries.' }
        $total = 0L
        $seen = @{}
        foreach ($entry in $archive.Entries) {
            $name = $entry.FullName.Replace('/', '\')
            if ($name.Contains(':') -or $name.StartsWith('\')) { throw 'The update ZIP contains an invalid path.' }
            $target = Get-FullPath (Join-Path $Destination $name)
            Assert-Contained $Destination $target
            if ($seen.ContainsKey($target)) { throw 'The update ZIP contains duplicate paths.' }
            $seen[$target] = $true
            $total += $entry.Length
            if ($total -gt 134217728 -or $entry.Length -gt 67108864) { throw 'The expanded update is unexpectedly large.' }
            if (($entry.ExternalAttributes -shr 16 -band 61440) -eq 40960) { throw 'The update ZIP contains symbolic links.' }
        }
        foreach ($entry in $archive.Entries) {
            $target = Get-FullPath (Join-Path $Destination $entry.FullName.Replace('/', '\'))
            if ($entry.FullName.EndsWith('/')) {
                New-Item -ItemType Directory -Path $target -Force | Out-Null
            } else {
                New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($target)) -Force | Out-Null
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $false)
            }
        }
    } finally { $archive.Dispose() }
}

function Read-UpdatePayload([string]$Package, [version]$ExpectedVersion) {
    $manifest = Get-Content -LiteralPath (Join-Path $Package 'payload\manifest.json') -Raw | ConvertFrom-Json
    if ($manifest.schemaVersion -ne 1 -or $manifest.product -ne 'SelectivePurge') { throw 'Unsupported update manifest.' }
    if ((Convert-ReleaseVersion $manifest.version) -ne $ExpectedVersion) { throw 'The update ZIP version does not match its release tag.' }
    if ($manifest.minimumUpdaterVersion -gt $updaterVersion) { throw 'This update requires a newer updater. Ask the publisher for a compatible transition release.' }
    $seen = @{}
    foreach ($file in $manifest.files) {
        if ($file.name -notmatch '^[A-Za-z0-9_.-]+$' -or $seen.ContainsKey($file.name)) { throw 'Invalid payload file name.' }
        $seen[$file.name] = $true
        $path = Join-Path $Package ('payload\dist\' + $file.name)
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $file.sha256) { throw ('Payload verification failed: ' + $file.name) }
    }
    foreach ($name in @('package.json', 'patcher.js', 'preload.js', 'renderer.js', 'renderer.css')) {
        if (-not $seen.ContainsKey($name)) { throw ('Update is missing ' + $name) }
    }
    $clientNames = @($manifest.clientFiles | ForEach-Object name)
    if ($clientNames.Count -ne 2 -or 'Update.cmd' -notin $clientNames -or 'Update-SelectivePurge.ps1' -notin $clientNames) { throw 'Invalid updater client payload.' }
    foreach ($file in $manifest.clientFiles) {
        if ((Get-FileHash -LiteralPath (Join-Path $Package ('client\' + $file.name)) -Algorithm SHA256).Hash -ne $file.sha256) { throw 'Updater client verification failed.' }
    }
    return $manifest
}

function Apply-VerifiedUpdate([string]$Root, [string]$Package, $Manifest) {
    $stamp = (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '-' + [Guid]::NewGuid().ToString('N')
    $stage = Join-Path $Root ('staging\update-' + $stamp)
    $backup = Join-Path $Root ('backups\update-' + $stamp)
    foreach ($path in @($stage, $backup, (Join-Path $Root 'dist'), (Join-Path $Root 'updater'), (Join-Path $Root 'build-manifest.json'))) { Assert-NoLinks $Root $path }
    New-Item -ItemType Directory -Path (Join-Path $stage 'dist'), (Join-Path $stage 'updater'), $backup -Force | Out-Null
    foreach ($file in $Manifest.files) {
        $target = Join-Path $stage ('dist\' + $file.name)
        Copy-Item -LiteralPath (Join-Path $Package ('payload\dist\' + $file.name)) -Destination $target
        if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $file.sha256) { throw 'The staged build failed verification.' }
    }
    foreach ($file in $Manifest.clientFiles) {
        if ($file.name -eq 'Update.cmd') { continue }
        $target = Join-Path $stage ('updater\' + $file.name)
        Copy-Item -LiteralPath (Join-Path $Package ('client\' + $file.name)) -Destination $target
        if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $file.sha256) { throw 'The staged updater failed verification.' }
    }
    Copy-Item -LiteralPath (Join-Path $Package 'payload\manifest.json') -Destination (Join-Path $stage 'build-manifest.json')
    $moved = @()
    $installed = @()
    try {
        foreach ($name in @('dist', 'updater', 'build-manifest.json')) {
            $active = Join-Path $Root $name
            if (Test-Path -LiteralPath $active) {
                Move-Item -LiteralPath $active -Destination (Join-Path $backup $name)
                $moved += $name
            }
            Move-Item -LiteralPath (Join-Path $stage $name) -Destination $active
            $installed += $name
        }
    } catch {
        foreach ($name in $installed) { Move-Item -LiteralPath (Join-Path $Root $name) -Destination (Join-Path $stage $name) }
        foreach ($name in $moved) { Move-Item -LiteralPath (Join-Path $backup $name) -Destination (Join-Path $Root $name) }
        throw
    }
    return $backup
}

try {
    $root = Get-FullPath $InstallRoot
    $markerPath = Join-Path $root 'selective-purge-install.json'
    Assert-NoLinks $root $markerPath
    $marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
    if ($marker.product -ne 'SelectivePurge' -or $marker.schemaVersion -ne 1) { throw 'No managed SelectivePurge installation was found.' }
    foreach ($name in @('update-channel.json', 'build-manifest.json', 'logs', 'downloads')) { Assert-NoLinks $root (Join-Path $root $name) }
    $channel = Get-Content -LiteralPath (Join-Path $root 'update-channel.json') -Raw | ConvertFrom-Json
    if ($channel.schemaVersion -ne 1 -or $channel.repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' -or $channel.assetName -ne 'SelectivePurge-Easy-Installer.zip') { throw 'Invalid update channel configuration.' }
    $installed = Get-Content -LiteralPath (Join-Path $root 'build-manifest.json') -Raw | ConvertFrom-Json
    $currentVersion = if ($installed.PSObject.Properties.Name -contains 'version') { Convert-ReleaseVersion $installed.version } else { [version]'0.0.0' }
    $logs = Join-Path $root 'logs'
    New-Item -ItemType Directory -Path $logs -Force | Out-Null
    Start-Transcript -LiteralPath (Join-Path $logs ('update-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.txt')) | Out-Null
    $transcriptStarted = $true
    Write-Host ('Checking SelectivePurge updates. Installed version: ' + $currentVersion) -ForegroundColor Cyan
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $headers = @{ 'User-Agent' = 'SelectivePurge-Updater'; 'Accept' = 'application/vnd.github+json' }
    $release = Invoke-RestMethod -Uri ('https://api.github.com/repos/' + $channel.repository + '/releases/latest') -Headers $headers -TimeoutSec 30
    $asset = Get-ReleaseAsset $release $channel.repository $channel.assetName
    if ($asset.Version -le $currentVersion) { Write-Host 'You already have the latest published version.' -ForegroundColor Green; exit 0 }
    Write-Host ('Version ' + $asset.Version + ' is available: ' + $release.html_url)
    if ($CheckOnly) { exit 0 }
    $answer = Read-Host 'Press Enter to download and update, or type Q to cancel'
    if ($answer -eq 'q') { Write-Host 'Update cancelled.'; exit 0 }
    $downloads = Join-Path $root 'downloads'
    $downloadDirectory = Join-Path $downloads ('release-' + [Guid]::NewGuid().ToString('N'))
    Assert-NoLinks $root $downloadDirectory
    New-Item -ItemType Directory -Path $downloadDirectory -Force | Out-Null
    $zipPath = Join-Path $downloadDirectory $channel.assetName
    Invoke-WebRequest -UseBasicParsing -Uri $asset.Url -OutFile $zipPath -Headers $headers -TimeoutSec 180
    if ((Get-Item -LiteralPath $zipPath).Length -ne $asset.Bytes -or (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash -ne $asset.Hash) { throw 'The downloaded release failed its size or SHA-256 check.' }
    $expanded = Join-Path $downloadDirectory 'expanded'
    Expand-CheckedArchive $zipPath $expanded
    $package = Join-Path $expanded 'SelectivePurge-Installer'
    $manifest = Read-UpdatePayload $package $asset.Version
    while (@(Get-Process -Name Discord, DiscordPTB, DiscordCanary, DiscordDevelopment -ErrorAction SilentlyContinue).Count -gt 0) {
        $answer = Read-Host 'Quit Discord from its tray icon, then press Enter. Type Q to cancel'
        if ($answer -eq 'q') { Write-Host 'Update cancelled before replacing the installed build.'; exit 0 }
    }
    $backup = Apply-VerifiedUpdate $root $package $manifest
    Write-Host ('Updated to version ' + $asset.Version + '. You can reopen Discord now.') -ForegroundColor Green
    Write-Host ('Previous build backup: ' + $backup)
} catch {
    Write-Host ('Update stopped: ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host 'If no release exists yet, the publisher must publish the first release before updates can work.'
    exit 1
} finally {
    if ($transcriptStarted) { Stop-Transcript | Out-Null }
}
