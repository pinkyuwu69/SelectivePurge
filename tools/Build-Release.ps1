[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$Repository = 'pinkyuwu69/SelectivePurge',
    [Parameter(Mandatory = $true)][string]$VencordDirectory,
    [string]$OutputDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'artifacts')
)
$ErrorActionPreference = 'Stop'
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Version must look like 1.2.3.' }
if ($Repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { throw 'Repository must look like owner/name.' }
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$pin = '39263b01c71bc93d0c31dab5df4d28dfc99f29aa'
$vencord = (Resolve-Path -LiteralPath $VencordDirectory).Path
$actualCommit = (& git.exe -C $vencord rev-parse HEAD | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $actualCommit -ne $pin) { throw ('Vencord must be checked out at ' + $pin) }
$plugin = Join-Path $repositoryRoot 'plugin'
if (-not (Test-Path -LiteralPath (Join-Path $plugin 'index.tsx'))) { throw 'Plugin source is missing.' }
$pluginDestination = Join-Path $vencord 'src\userplugins\selectivePurge'
if (Test-Path -LiteralPath $pluginDestination) { throw 'Use a clean Vencord checkout without an existing selectivePurge userplugin.' }
New-Item -ItemType Directory -Path (Split-Path -Parent $pluginDestination) -Force | Out-Null
Copy-Item -LiteralPath $plugin -Destination $pluginDestination -Recurse

function Invoke-Checked([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw ($Executable + ' failed with exit code ' + $LASTEXITCODE) }
}

Push-Location $vencord
try {
    Invoke-Checked 'npx.cmd' @('--yes', 'pnpm@12.29.0', 'install', '--frozen-lockfile')
    Invoke-Checked 'npx.cmd' @('--yes', 'pnpm@12.29.0', 'test:ts')
    Invoke-Checked 'node.exe' @('--test', 'src/userplugins/selectivePurge/tests/engine.test.mjs', 'src/userplugins/selectivePurge/tests/ui.test.mjs')
    Invoke-Checked 'npx.cmd' @('--yes', 'pnpm@12.29.0', 'exec', 'oxlint', '--no-ignore', 'src/userplugins/selectivePurge/index.tsx', 'src/userplugins/selectivePurge/engine.ts')
    Invoke-Checked 'npx.cmd' @('--yes', 'pnpm@12.29.0', 'build', '--dev', '--disable-updater')
} finally { Pop-Location }

$output = [IO.Path]::GetFullPath($OutputDirectory)
$stage = Join-Path $output ('package-' + [Guid]::NewGuid().ToString('N'))
$package = Join-Path $stage 'SelectivePurge-Installer'
New-Item -ItemType Directory -Path $package -Force | Out-Null
Get-ChildItem -LiteralPath (Join-Path $repositoryRoot 'installer') -Force | Copy-Item -Destination $package -Recurse
$dist = Join-Path $package 'payload\dist'
$sources = Join-Path $package 'source'
New-Item -ItemType Directory -Path $dist, $sources -Force | Out-Null
Get-ChildItem -LiteralPath (Join-Path $vencord 'dist') -File | Copy-Item -Destination $dist
Set-Content -LiteralPath (Join-Path $dist 'package.json') -Value '{}' -Encoding ASCII
Copy-Item -LiteralPath (Join-Path $vencord 'LICENSE') -Destination (Join-Path $package 'LICENSE') -Force
$files = @(Get-ChildItem -LiteralPath $dist -File | Sort-Object Name | ForEach-Object {
    @{ name = $_.Name; bytes = $_.Length; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
})
$clients = @(Get-ChildItem -LiteralPath (Join-Path $package 'client') -File | Sort-Object Name | ForEach-Object {
    @{ name = $_.Name; bytes = $_.Length; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
})
@{ schemaVersion = 1; product = 'SelectivePurge'; version = $Version; minimumUpdaterVersion = 1;
   sourceCommit = $pin; buildArguments = @('--dev', '--disable-updater'); builtAtUtc = [DateTime]::UtcNow.ToString('o');
   files = $files; clientFiles = $clients } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $package 'payload\manifest.json') -Encoding UTF8
@{ schemaVersion = 1; repository = $Repository; assetName = 'SelectivePurge-Easy-Installer.zip' } |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $package 'update-channel.json') -Encoding UTF8
$sourceZip = Join-Path $sources 'Vencord-with-SelectivePurge-source.zip'
Invoke-Checked 'git.exe' @('-C', $vencord, 'archive', '--format=zip', ('--output=' + $sourceZip), 'HEAD')
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::Open($sourceZip, [IO.Compression.ZipArchiveMode]::Update)
try {
    foreach ($file in Get-ChildItem -LiteralPath $plugin -File -Recurse) {
        $name = 'src/userplugins/selectivePurge/' + $file.FullName.Substring($plugin.Length + 1).Replace('\', '/')
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $name) | Out-Null
    }
} finally { $archive.Dispose() }
Invoke-Checked 'powershell.exe' @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $package 'Install-SelectivePurge.ps1'), '-ValidateOnly')
Invoke-Checked 'powershell.exe' @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $repositoryRoot 'tests\Test-Installer.ps1'), '-PackageDirectory', $package, '-TestDirectory', $stage)
Invoke-Checked 'powershell.exe' @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $repositoryRoot 'tests\Test-Updater.ps1'), '-PackageDirectory', $package, '-TestDirectory', $stage)
$zip = Join-Path $output 'SelectivePurge-Easy-Installer.zip'
Compress-Archive -LiteralPath $package -DestinationPath $zip -Force
Write-Output ('Release package: ' + $zip)
