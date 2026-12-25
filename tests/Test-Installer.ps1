[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$PackageDirectory, [string]$TestDirectory = $env:TEMP)
$ErrorActionPreference = 'Stop'
$package = (Resolve-Path -LiteralPath $PackageDirectory).Path
$testRoot = Join-Path $TestDirectory ('SelectivePurge installer tests ' + [Guid]::NewGuid().ToString('N'))
$legacyPowerShell = (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')
New-Item -ItemType Directory -Path $testRoot | Out-Null
$passed = 0

function Assert-Test([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Invoke-InstallerTest([string]$PackagePath, [string]$Target, [string]$Mode = '-PrepareOnly') {
    $scriptPath = Join-Path $PackagePath 'Install-SelectivePurge.ps1'
    $priorPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $output = & $legacyPowerShell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $scriptPath $Mode -InstallRoot $Target 2>&1
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $priorPreference }
    return @{ Code = $code; Output = ($output -join "`n") }
}

function Pass([string]$Name) {
    $script:passed++
    Write-Output ('PASS: ' + $Name)
}

$target = Join-Path $testRoot 'permanent installation'
$result = Invoke-InstallerTest $package $target '-ValidateOnly'
Assert-Test ($result.Code -eq 0) $result.Output
Assert-Test (-not (Test-Path -LiteralPath $target)) 'Validation created an installation folder.'
Pass 'Payload validation without changing files'

$result = Invoke-InstallerTest $package $target
Assert-Test ($result.Code -eq 0) $result.Output
Assert-Test (Test-Path -LiteralPath (Join-Path $target 'dist\renderer.js')) 'Prepared build is missing.'
Assert-Test (Test-Path -LiteralPath (Join-Path $target 'logs')) 'Logs are missing.'
Assert-Test (@(Get-ChildItem -LiteralPath (Join-Path $target 'downloads')).Count -eq 0) 'Prepare-only downloaded an executable.'
Pass 'Windows PowerShell 5.1 first-time preparation, with spaces in the path'

$originalHash = (Get-FileHash -LiteralPath (Join-Path $target 'dist\renderer.js')).Hash
$result = Invoke-InstallerTest $package $target
Assert-Test ($result.Code -eq 0) $result.Output
$backups = @(Get-ChildItem -LiteralPath (Join-Path $target 'backups') -Directory -Filter 'dist-*')
Assert-Test ($backups.Count -eq 1) 'Update did not create exactly one backup.'
Assert-Test ((Get-FileHash -LiteralPath (Join-Path $backups[0].FullName 'renderer.js')).Hash -eq $originalHash) 'Backup contents do not match the old build.'
Pass 'Repeat installation preserves a verified previous-build backup'

$unowned = Join-Path $testRoot 'unrelated directory'
New-Item -ItemType Directory -Path $unowned | Out-Null
Set-Content -LiteralPath (Join-Path $unowned 'keep.txt') -Value 'keep'
$result = Invoke-InstallerTest $package $unowned
Assert-Test ($result.Code -ne 0) 'Unrelated directory was accepted.'
Assert-Test ((Get-Content -LiteralPath (Join-Path $unowned 'keep.txt')) -eq 'keep') 'Unrelated files changed.'
Assert-Test (-not (Test-Path -LiteralPath (Join-Path $unowned 'selective-purge-install.json'))) 'Unrelated directory was marked as owned.'
Pass 'Refuses non-empty folders it does not own'

$badPackage = Join-Path $testRoot 'corrupt package'
New-Item -ItemType Directory -Path $badPackage | Out-Null
Copy-Item -LiteralPath (Join-Path $package 'Install-SelectivePurge.ps1') -Destination $badPackage
Copy-Item -LiteralPath (Join-Path $package 'payload') -Destination $badPackage -Recurse
Add-Content -LiteralPath (Join-Path $badPackage 'payload\dist\renderer.js') -Value 'tampered'
$result = Invoke-InstallerTest $badPackage $target
Assert-Test ($result.Code -ne 0 -and $result.Output.Contains('integrity check')) 'Corrupted payload was accepted.'
Assert-Test ((Get-FileHash -LiteralPath (Join-Path $target 'dist\renderer.js')).Hash -eq $originalHash) 'A corrupt update changed the active build.'
Assert-Test (@(Get-ChildItem -LiteralPath (Join-Path $target 'backups') -Directory -Filter 'dist-*').Count -eq 1) 'A corrupt update altered backups.'
Pass 'Rejects a corrupt payload before changing an existing installation'

Copy-Item -LiteralPath (Join-Path $package 'payload\dist\renderer.js') -Destination (Join-Path $badPackage 'payload\dist\renderer.js') -Force
$manifestPath = Join-Path $badPackage 'payload\manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$manifest.files[0].name = '..\escape.js'
$manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $manifestPath
$traversalTarget = Join-Path $testRoot 'traversal target'
$result = Invoke-InstallerTest $badPackage $traversalTarget
Assert-Test ($result.Code -ne 0 -and $result.Output.Contains('invalid or duplicate')) 'Traversal payload name was accepted.'
Assert-Test (-not (Test-Path -LiteralPath $traversalTarget)) 'Traversal attempt created the installation directory.'
Pass 'Rejects manifest path traversal'

$result = Invoke-InstallerTest $package ([IO.Path]::GetPathRoot($testRoot))
Assert-Test ($result.Code -ne 0 -and $result.Output.Contains('root of a drive')) 'Drive root was accepted.'
Pass 'Refuses installation into a drive root'

$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $package 'Install-SelectivePurge.ps1'), [ref]$null, [ref]$parseErrors)
Assert-Test (@($parseErrors).Count -eq 0) 'Installer parser errors.'
foreach ($definition in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
    . ([scriptblock]::Create($definition.Extent.Text))
}

$script:downloadBytes = [byte[]]@(77, 90, 1, 2, 3, 4)
$hashFile = Join-Path $testRoot 'expected.exe'
[IO.File]::WriteAllBytes($hashFile, $script:downloadBytes)
$expectedHash = (Get-FileHash -LiteralPath $hashFile -Algorithm SHA256).Hash
$script:mockRelease = [pscustomobject]@{ assets = @([pscustomobject]@{ name = 'VencordInstallerCli.exe'; browser_download_url = 'https://github.com/Vencord/Installer/releases/download/test/VencordInstallerCli.exe'; digest = 'sha256:' + $expectedHash }) }
function Invoke-RestMethod { param($Uri, $Headers, $TimeoutSec) return $script:mockRelease }
function Invoke-WebRequest { param([switch]$UseBasicParsing, $Uri, $OutFile, $Headers, $TimeoutSec) [IO.File]::WriteAllBytes($OutFile, $script:downloadBytes) }
$mockDownloads = Join-Path $testRoot 'mock downloads'
New-Item -ItemType Directory -Path $mockDownloads | Out-Null
$downloaded = Get-OfficialInstaller $mockDownloads
Assert-Test ((Get-FileHash -LiteralPath $downloaded).Hash -eq $expectedHash) 'Verified official-download fixture failed.'
Pass 'Official downloader validates the release URL and published digest (mocked network)'

$script:mockRelease.assets[0].digest = 'sha256:' + ('0' * 64)
$rejected = $false
try { Get-OfficialInstaller $mockDownloads | Out-Null } catch { $rejected = $_.Exception.Message.Contains('SHA-256') }
Assert-Test $rejected 'Mismatched published digest was accepted.'
Pass 'Rejects a download that does not match the published digest'

$script:mockRelease.assets[0].browser_download_url = 'https://example.com/VencordInstallerCli.exe'
$rejected = $false
try { Get-OfficialInstaller $mockDownloads | Out-Null } catch { $rejected = $_.Exception.Message.Contains('unexpected') }
Assert-Test $rejected 'An unapproved download host was accepted.'
Pass 'Refuses release download addresses outside the official repository'

Write-Output ('All ' + $passed + ' installer checks passed. No Discord installation was patched.')

