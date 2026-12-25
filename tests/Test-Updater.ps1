[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$PackageDirectory, [string]$TestDirectory = $env:TEMP)
$ErrorActionPreference = 'Stop'
$package = (Resolve-Path -LiteralPath $PackageDirectory).Path
$testRoot = Join-Path $TestDirectory ('SelectivePurge updater tests ' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
$updaterVersion = 1
$passed = 0
function Assert-Test([bool]$Value, [string]$Message) { if (-not $Value) { throw $Message } }
function Pass([string]$Message) { $script:passed++; Write-Output ('PASS: ' + $Message) }
function Expect-Failure([scriptblock]$Action, [string]$Text) {
    $failed = $false
    try { & $Action | Out-Null } catch { $failed = $_.Exception.Message.Contains($Text) }
    Assert-Test $failed ('Expected rejection containing: ' + $Text)
}
function Invoke-TestPowerShell([string[]]$Arguments) {
    $priorPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $output = & powershell.exe @Arguments 2>&1
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $priorPreference }
    return @{ Code = $code; Output = ($output -join "`n") }
}
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $package 'client\Update-SelectivePurge.ps1'), [ref]$null, [ref]$parseErrors)
Assert-Test (@($parseErrors).Count -eq 0) 'Updater parse errors'
foreach ($definition in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
    . ([scriptblock]::Create($definition.Extent.Text))
}

$asset = [pscustomobject]@{ name = 'SelectivePurge-Easy-Installer.zip'; browser_download_url = 'https://github.com/pinkyuwu69/SelectivePurge/releases/download/v1.0.1/SelectivePurge-Easy-Installer.zip'; digest = 'sha256:' + ('A' * 64); size = 1234 }
$release = [pscustomobject]@{ draft = $false; prerelease = $false; tag_name = 'v1.0.1'; assets = @($asset) }
$selected = Get-ReleaseAsset $release 'pinkyuwu69/SelectivePurge' 'SelectivePurge-Easy-Installer.zip'
Assert-Test ($selected.Hash -eq ('A' * 64) -and $selected.Version -eq [version]'1.0.1') 'Stable release/digest selection failed.'
Assert-Test ((Convert-ReleaseVersion 'v1.0.10') -gt (Convert-ReleaseVersion '1.0.9')) 'Versions compare lexically instead of numerically.'
Pass 'Stable release selection, mandatory digest, and numeric version ordering'

$asset.browser_download_url = 'https://example.com/SelectivePurge-Easy-Installer.zip'
Expect-Failure { Get-ReleaseAsset $release 'pinkyuwu69/SelectivePurge' 'SelectivePurge-Easy-Installer.zip' } 'outside'
$asset.browser_download_url = 'https://github.com/pinkyuwu69/SelectivePurge/releases/download/v1.0.1/SelectivePurge-Easy-Installer.zip'
$asset.digest = ''
Expect-Failure { Get-ReleaseAsset $release 'pinkyuwu69/SelectivePurge' 'SelectivePurge-Easy-Installer.zip' } 'digest'
$asset.digest = 'sha256:' + ('A' * 64)
$release.prerelease = $true
Expect-Failure { Get-ReleaseAsset $release 'pinkyuwu69/SelectivePurge' 'SelectivePurge-Easy-Installer.zip' } 'stable'
$release.prerelease = $false
Pass 'Rejects other hosts, missing hashes, and prereleases'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$badZip = Join-Path $testRoot 'bad.zip'
$zip = [IO.Compression.ZipFile]::Open($badZip, [IO.Compression.ZipArchiveMode]::Create)
try { $zip.CreateEntry('../escape.txt') | Out-Null } finally { $zip.Dispose() }
Expect-Failure { Expand-CheckedArchive $badZip (Join-Path $testRoot 'expanded-bad') } 'outside'
Assert-Test (-not (Test-Path -LiteralPath (Join-Path $testRoot 'escape.txt'))) 'ZIP escaped extraction root.'
Pass 'Rejects ZIP path traversal before extraction'

$fixtureParent = Join-Path $testRoot 'fixture'
$fixture = Join-Path $fixtureParent 'SelectivePurge-Installer'
New-Item -ItemType Directory -Path $fixture -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $package 'payload'), (Join-Path $package 'client') -Destination $fixture -Recurse
$manifestPath = Join-Path $fixture 'payload\manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$manifest.version = '1.0.1'
$renderer = Join-Path $fixture 'payload\dist\renderer.js'
Add-Content -LiteralPath $renderer -Value '// update fixture'
$entry = @($manifest.files | Where-Object name -eq 'renderer.js')[0]
$entry.sha256 = (Get-FileHash -LiteralPath $renderer -Algorithm SHA256).Hash
$entry.bytes = (Get-Item -LiteralPath $renderer).Length
$manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
$verified = Read-UpdatePayload $fixture ([version]'1.0.1')
Expect-Failure { Read-UpdatePayload $fixture ([version]'1.0.2') } 'does not match'
Pass 'Verifies update payload and release version binding'

Add-Content -LiteralPath (Join-Path $fixture 'client\Update.cmd') -Value 'tampered'
Expect-Failure { Read-UpdatePayload $fixture ([version]'1.0.1') } 'verification'
Copy-Item -LiteralPath (Join-Path $package 'client\Update.cmd') -Destination (Join-Path $fixture 'client\Update.cmd') -Force
Pass 'Rejects a modified updater client'

$root = Join-Path $testRoot 'installed app'
$result = Invoke-TestPowerShell @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $package 'Install-SelectivePurge.ps1'), '-PrepareOnly', '-InstallRoot', $root)
Assert-Test ($result.Code -eq 0) $result.Output
$before = (Get-FileHash -LiteralPath (Join-Path $root 'dist\renderer.js')).Hash
$backup = Apply-VerifiedUpdate $root $fixture $verified
Assert-Test ((Get-FileHash -LiteralPath (Join-Path $backup 'dist\renderer.js')).Hash -eq $before) 'Prior build was not backed up.'
Assert-Test ((Get-FileHash -LiteralPath (Join-Path $root 'dist\renderer.js')).Hash -eq $entry.sha256) 'New build was not installed.'
Assert-Test ((Get-Content -LiteralPath (Join-Path $root 'build-manifest.json') -Raw | ConvertFrom-Json).version -eq '1.0.1') 'Version record was not updated.'
Pass 'Applies a verified update with build and updater backups'

$manifest.version = '1.0.2'
$manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
$verified = Read-UpdatePayload $fixture ([version]'1.0.2')
$script:failMoveOnce = $true
function Move-Item {
    param([string]$LiteralPath, [string]$Destination)
    if ($script:failMoveOnce -and $LiteralPath.Contains('\staging\') -and $LiteralPath.EndsWith('\build-manifest.json')) {
        $script:failMoveOnce = $false
        throw 'Simulated interrupted replacement'
    }
    Microsoft.PowerShell.Management\Move-Item -LiteralPath $LiteralPath -Destination $Destination
}
Expect-Failure { Apply-VerifiedUpdate $root $fixture $verified } 'Simulated'
Assert-Test ((Get-Content -LiteralPath (Join-Path $root 'build-manifest.json') -Raw | ConvertFrom-Json).version -eq '1.0.1') 'Rollback did not restore the version record.'
Assert-Test ((Get-FileHash -LiteralPath (Join-Path $root 'dist\renderer.js')).Hash -eq $entry.sha256) 'Rollback did not restore the previous build.'
Remove-Item Function:\Move-Item
Pass 'Restores the previous build and updater after an interrupted swap'

$e2eRoot = Join-Path $testRoot 'end to end install'
$result = Invoke-TestPowerShell @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $package 'Install-SelectivePurge.ps1'), '-PrepareOnly', '-InstallRoot', $e2eRoot)
Assert-Test ($result.Code -eq 0) $result.Output
$manifest.version = '1.0.1'
$manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
$fixtureZip = Join-Path $testRoot 'SelectivePurge-Easy-Installer.zip'
Compress-Archive -LiteralPath $fixture -DestinationPath $fixtureZip
$driver = Join-Path $testRoot 'run mocked update.ps1'
@'
param($Root, $FixtureZip)
$ErrorActionPreference = 'Stop'
function Invoke-RestMethod {
    param($Uri, $Headers, $TimeoutSec)
    return [pscustomobject]@{ draft = $false; prerelease = $false; tag_name = 'v1.0.1'; html_url = 'https://github.com/pinkyuwu69/SelectivePurge/releases/tag/v1.0.1'; assets = @([pscustomobject]@{
        name = 'SelectivePurge-Easy-Installer.zip'; browser_download_url = 'https://github.com/pinkyuwu69/SelectivePurge/releases/download/v1.0.1/SelectivePurge-Easy-Installer.zip';
        digest = 'sha256:' + (Get-FileHash -LiteralPath $FixtureZip -Algorithm SHA256).Hash; size = (Get-Item -LiteralPath $FixtureZip).Length
    }) }
}
function Invoke-WebRequest { param([switch]$UseBasicParsing, $Uri, $OutFile, $Headers, $TimeoutSec) Copy-Item -LiteralPath $FixtureZip -Destination $OutFile }
function Get-Process { param($Name, $ErrorAction) return @() }
function Read-Host { param($Prompt) return '' }
& (Join-Path $Root 'updater\Update-SelectivePurge.ps1') -InstallRoot $Root
if ((Get-Content -LiteralPath (Join-Path $Root 'build-manifest.json') -Raw | ConvertFrom-Json).version -ne '1.0.1') { throw 'Update did not complete.' }
'@ | Set-Content -LiteralPath $driver -Encoding UTF8
$result = Invoke-TestPowerShell @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $driver, '-Root', $e2eRoot, '-FixtureZip', $fixtureZip)
Assert-Test ($result.Code -eq 0) $result.Output
Pass 'Complete updater run, including replacing its own files, on Windows PowerShell 5.1 with mocked network'

Write-Output ('All ' + $passed + ' updater checks passed. No real network update or Discord patch was performed.')

