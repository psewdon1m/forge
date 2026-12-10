param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][ValidatePattern('^[0-9]+\.[0-9]+\.[0-9]+$')][string]$Version,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$PackageSha256,
    [string]$PreviousDelivery,
    [switch]$RequireOffline,
    [string]$OfflineIsolationExceptionReason,
    [string]$NativeInstallEvidence
)

$ErrorActionPreference = 'Stop'
$networkChecks = [Collections.Generic.List[string]]::new()
function Get-ActiveNonLoopbackCount {
    return @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
        $_.OperationalStatus -eq [System.Net.NetworkInformation.OperationalStatus]::Up -and
        $_.NetworkInterfaceType -ne [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback
    }).Count
}

function Confirm-Offline([string]$Checkpoint) {
    if (!$RequireOffline) { return }
    if (Get-ActiveNonLoopbackCount) {
        throw "Offline qualification requires a Windows environment with no active non-loopback adapters ($Checkpoint)."
    }
    $networkChecks.Add($Checkpoint)
}

$recordException = $PSBoundParameters.ContainsKey('OfflineIsolationExceptionReason')
if ($recordException) {
    if (!$RequireOffline -or $PreviousDelivery -or [string]::IsNullOrWhiteSpace($OfflineIsolationExceptionReason) -or !$NativeInstallEvidence) {
        throw 'The offline isolation exception requires -RequireOffline, a reason, and native install evidence for the same installer. Wizard upgrades require their own verification.'
    }
} else {
    if ($NativeInstallEvidence) { throw 'Native install evidence is used only with the explicit offline isolation exception.' }
    Confirm-Offline 'preflight'
}
$installerPath = (Resolve-Path -LiteralPath $Installer).ProviderPath
$metadata = (Get-Item -LiteralPath $installerPath).VersionInfo
$fileVersion = @($metadata.FileMajorPart, $metadata.FileMinorPart, $metadata.FileBuildPart, $metadata.FilePrivatePart) -join '.'
$productVersion = $metadata.ProductVersion.TrimEnd()
if ($fileVersion -ne "$Version.0" -or $productVersion -ne $Version) {
    throw "Unexpected installer file version $fileVersion and product version $productVersion."
}

if ($recordException) {
    $connected = Get-ActiveNonLoopbackCount
    if (!$connected) { throw 'Offline network preflight passed. Run the installer qualification with -RequireOffline.' }
    $installerSha256 = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $evidencePath = (Resolve-Path -LiteralPath $NativeInstallEvidence).ProviderPath
    $evidence = Get-Content -Raw -LiteralPath $evidencePath | ConvertFrom-Json
    if ($evidence.nativeInstallAt -isnot [bool] -or !$evidence.nativeInstallAt -or
        $evidence.revision -cnotmatch '^[0-9a-f]{40}$' -or $evidence.packageSha256 -cne $PackageSha256 -or
        $evidence.wizardSha256 -cne $installerSha256) {
        throw 'Native install evidence must verify the exact Windows package and installer.'
    }
    [ordered]@{
        outcome = 'WAIVED'
        check = 'isolatedOfflineGraphicalInstaller'
        scope = 'local-privacy-pipeline-qualification'
        reasonCode = 'ISOLATED_OFFLINE_WINDOWS_UNAVAILABLE'
        reason = $OfflineIsolationExceptionReason.Trim()
        revision = $evidence.revision
        version = $Version
        packageSha256 = $PackageSha256
        installerSha256 = $installerSha256
        nativeInstallEvidenceSha256 = (Get-FileHash -LiteralPath $evidencePath -Algorithm SHA256).Hash.ToLowerInvariant()
        windowsBuild = [Environment]::OSVersion.Version.Build
        observedAtUtc = [DateTime]::UtcNow.ToString('o')
        activeNonLoopbackAdapters = $connected
        systemNetworkIsolation = 'unavailable-on-test-host'
        wizardExecuted = $false
    } | ConvertTo-Json -Compress
    return
}

$appId = '{738940DB-1491-459D-92DF-8571C6C3460C}_is1'
$uninstall = "HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/$appId"
$desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Forge.lnk'
if ((Test-Path -LiteralPath $uninstall) -or (Test-Path -LiteralPath $desktop)) {
    throw 'Use an isolated Windows profile with no existing Forge wizard registration or desktop shortcut.'
}

$fixtureId = [Guid]::NewGuid().ToString('N').Substring(0, 8)
# TEMP may be an 8.3 path on Windows runners. Shell links report the long path.
$fixture = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "Forge-Wizard-$fixtureId"
$destination = if ($PreviousDelivery) {
    Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Forge'
} else {
    Join-Path $fixture 'Custom Forge Folder'
}
$installation = Join-Path $destination 'Installation'
$launcher = Join-Path $installation 'Forge Launcher.exe'
$group = "Forge Qualification $fixtureId"
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) "$group/Forge.lnk"
$log = Join-Path $fixture 'install.log'
New-Item -ItemType Directory -Path $fixture | Out-Null
$shell = New-Object -ComObject WScript.Shell

function Invoke-Wizard([string]$Tasks) {
    Confirm-Offline 'before-install'
    $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART',
        ('/GROUP="' + $group + '"'), ('/TASKS="' + $Tasks + '"'),
        ('/LOG="' + $log + '"'))
    if (!$PreviousDelivery) { $arguments += '/DIR="' + $destination + '"' }
    $result = Start-Process -FilePath $installerPath -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden
    Confirm-Offline 'after-install'
    if ($result.ExitCode -ne 0) {
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 30 }
        throw "Forge installer failed with exit code $($result.ExitCode)."
    }
    $record = & $launcher status | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $record.version -ne $Version -or $record.packageSha256 -ne $PackageSha256) {
        throw 'The launcher did not verify the installed version and package.'
    }
    return $record
}

function Verify-Shortcut([string]$Path) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf) -or $shell.CreateShortcut($Path).TargetPath -ne $launcher) {
        throw "The shortcut does not target the selected installation: $Path"
    }
}

$profile = Join-Path $destination 'Profile'
$sentinel = Join-Path $profile 'qualification.txt'
if ($PreviousDelivery) {
    if (Test-Path -LiteralPath $destination) { throw 'Use an isolated profile for the in-place upgrade.' }
    $previous = (Resolve-Path -LiteralPath $PreviousDelivery).ProviderPath
    $previousManifest = Join-Path $previous 'forge-release.json'
    $older = Get-Content -Raw -LiteralPath $previousManifest | ConvertFrom-Json
    if ($older.version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$' -or [version]$older.version -ge [version]$Version) {
        throw 'The upgrade fixture must be older than the installer.'
    }
    $previousActive = & (Join-Path $previous "Forge-Setup-$($older.version).exe") install $previousManifest (Join-Path $previous 'forge-release.sig') (Join-Path $previous "forge-$($older.version)-windows-x64.zip") | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $previousActive.version -ne $older.version) { throw 'Could not install the previous release.' }
    New-Item -ItemType Directory -Path $profile | Out-Null
    [IO.File]::WriteAllText($sentinel, 'Retained Forge profile')
}

$initial = Invoke-Wizard ''
Verify-Shortcut $menu
if (Test-Path -LiteralPath $desktop) { throw 'Setup created a desktop shortcut without selection.' }
if ($PreviousDelivery) {
    $job = Get-Content -Raw -LiteralPath (Join-Path $installation 'update-job.json') | ConvertFrom-Json
    $backups = @(Get-ChildItem -LiteralPath (Join-Path $destination 'Backups') -File -Filter '*.zip')
    if ($initial.slot -eq $previousActive.slot -or $job.previous.slot -ne $previousActive.slot -or
        $job.candidate.slot -ne $initial.slot -or $job.phase -ne 'healthy' -or $backups.Count -ne 1 -or
        $job.backup.info.sourceVersion -ne $older.version -or
        (Get-FileHash -LiteralPath $backups[0].FullName -Algorithm SHA256).Hash -ne $job.backup.info.archiveSha256 -or
        [IO.File]::ReadAllText($sentinel) -ne 'Retained Forge profile') {
        throw 'The wizard did not upgrade in place while retaining a verified rollback backup and profile.'
    }
    $previousSlot = Join-Path $installation "slots/$($previousActive.slot)/Forge.exe"
    if (!(Test-Path -LiteralPath $previousSlot -PathType Leaf)) { throw 'The previous runtime is unavailable for rollback.' }
} else {
    New-Item -ItemType Directory -Path $profile | Out-Null
    [IO.File]::WriteAllText($sentinel, 'Retained Forge profile')
}
$entry = Join-Path $installation "slots/$($initial.slot)/resources/app/dist/index.html"
$entryHash = (Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash
[IO.File]::WriteAllText($entry, 'Damaged installer qualification file')
$repeat = Invoke-Wizard 'desktopicon'
if ($repeat.slot -ne $initial.slot -or (Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash -ne $entryHash -or
    [IO.File]::ReadAllText($sentinel) -ne 'Retained Forge profile') {
    throw 'Reinstall did not restore the release files and preserve the active slot and profile.'
}
Verify-Shortcut $desktop
if (!(Test-Path -LiteralPath $uninstall)) { throw 'Forge is missing from installed apps.' }

$uninstaller = @(Get-ChildItem -LiteralPath (Join-Path $destination 'Installer') -File -Filter 'unins*.exe')
if ($uninstaller.Count -ne 1) { throw 'Expected one Forge uninstaller.' }
Confirm-Offline 'before-uninstall'
$result = Start-Process -FilePath $uninstaller[0].FullName -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') -Wait -PassThru -WindowStyle Hidden
Confirm-Offline 'after-uninstall'
if ($result.ExitCode -ne 0 -or (Test-Path -LiteralPath $installation) -or
    (Test-Path -LiteralPath $desktop) -or (Test-Path -LiteralPath $menu) -or (Test-Path -LiteralPath $uninstall) -or
    [IO.File]::ReadAllText($sentinel) -ne 'Retained Forge profile') {
    throw 'Uninstall did not remove managed files and shortcuts while preserving the profile.'
}

$active = Invoke-Wizard 'desktopicon'
$worker = Join-Path $fixture 'forge-removal.exe'
Copy-Item -LiteralPath (Join-Path $installation "slots/$($active.slot)/forge-update-helper.exe") -Destination $worker
$nestedProject = Join-Path $installation 'Nested project/.forge/workspace.sqlite'
New-Item -ItemType Directory -Path (Split-Path -Parent $nestedProject) -Force | Out-Null
[IO.File]::WriteAllText($nestedProject, 'Preserved project metadata')
Confirm-Offline 'before-full-removal'
& $worker remove-installation $installation
if ($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath $launcher) -or (Test-Path -LiteralPath $sentinel) -or
    (Test-Path -LiteralPath $desktop) -or (Test-Path -LiteralPath $menu) -or (Test-Path -LiteralPath $uninstall) -or
    [IO.File]::ReadAllText($nestedProject) -ne 'Preserved project metadata') {
    throw 'Full removal did not remove local application data and retain the nested project.'
}
Confirm-Offline 'after-full-removal'
Remove-Item -LiteralPath $worker

[ordered]@{
    outcome = 'PASS'
    version = $Version
    fileVersion = $fileVersion
    productVersion = $productVersion
    windowsBuild = [Environment]::OSVersion.Version.Build
    packageSha256 = $PackageSha256
    installerSha256 = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    systemNetworkIsolation = $(if ($RequireOffline) { 'no-active-adapters-at-checkpoints' } else { 'not-assessed' })
    networkIsolationCheckpoints = $networkChecks.ToArray()
    customDestination = !$PreviousDelivery
    upgradedInPlaceAndRetainedRollback = [bool]$PreviousDelivery
    startMenuShortcut = $true
    uncheckedDesktopShortcut = $true
    selectedDesktopShortcut = $true
    reinstallRestoredReleaseFilesAndPreservedSlot = $true
    uninstallPreservedProfile = $true
    fullRemovalRemovedApplicationDataAndPreservedNestedProject = $true
} | ConvertTo-Json -Compress
