# Building and qualifying a Forge release

## Operator context

Before building, publishing or recovering, record the host and checkout or delivery directory, current revision or release tag, and the target paths in the local operations record. Check those values before running a command that changes a tag, a release, the active installation or project state. Public evidence should use the role of the host and the verified release identifiers. Keep private hostnames and user paths in the local record.

| Operation | Host and working directory | Context to verify |
| --- | --- | --- |
| Source checks and dispatch | Windows development host, Forge checkout root | Clean checkout, matching manifest version, `psewdon1m/forge` origin and exact qualified tag |
| Draft publication | Release operator host, extracted verified signed delivery | Matching signing run ID, commit, tag and staged inventory before uploading |
| External verification and install | Supported Windows 11 x64, isolated standard-user account, and a separate directory containing the independently downloaded delivery | Windows build, standard user profile, immutable release ID, package and setup digests |
| Recovery | Affected Windows user account, authenticated installed launcher | Active version and slot, current update job and hash of the selected recovery ZIP |

Use the release and recovery procedures below for repeat operations. If an incident needs a temporary workaround, record its issue or incident ID and removal condition in the operations record. Update the corresponding runbook and retire the workaround when the corrected release is qualified.

## Independent Scheme releases

Scheme uses the version in `packages/scheme-editor/package.json`. Its module
tag is `scheme-vMAJOR.MINOR.PATCH` at the exact remote Forge `main` commit.
Forge desktop keeps its `forge-v*` release procedure below.

1. Set the Forge Actions variable `SCHEME_KERNEL_COMPAT_REVISION` to the
   full Kernel commit used for the browser compatibility tests. For
   publication, set `SCHEME_KERNEL_COMPAT_TAG` to the published Stable Kernel
   tag at that commit. The Kernel revision must include the standalone
   discovery support and the candidate artifact test fixture.
2. Confirm Forge release immutability is enabled. Allow `scheme-v*` as a
   tag deployment policy on the existing `forge-release-signing` environment.
   Keep required reviewers, the existing `forge-v*` policy and the Forge trust
   key. The signing job receives the production key after approval.
3. For the pilot, run **Verify Scheme** and **Verify Forge** at the same
   revision. Record runner minutes and wall time. Keep
   `FORGE_SCHEME_SCOPED_CI` unset during comparison. After the pilot, set it to
   `true` to route changes limited to the Scheme package and its desktop
   test through the smaller lane. Shared paths, ambiguous comparisons and
   manually dispatched **Verify Forge** runs use the full Forge checks.
4. Push the exact Scheme tag after the compatible Kernel release is public.
   **Publish signed Scheme** runs the host checks, qualifies the exact browser
   candidate under Part 12 and requests signing approval. The publication job
   verifies the immutable prerelease and downloads each file anonymously
   before promoting it to Stable with the desktop Latest pointer preserved.
5. In Kernel, open **Settings → Topology Map** and explicitly check, stage,
   preview and activate the release. A manual offline rollback selects the
   preserved previous editor. Both versions use the same map data.

Forge desktop records the Scheme pin in its build provenance. Its release
candidate checks the source tree and compares the built browser payload to
the same version's signed Scheme delivery. The initial Scheme 0.0.3 pin can
use the immutable `forge-v0.0.22` companion until the standalone version is
published. Kernel's release still verifies its locally bundled signed pin.

## Local candidate

Use the pinned Windows x64 toolchain and run the desktop tests before preparing a delivery. Local qualification does not require a GitHub signing key.

```powershell
./scripts/setup.ps1
cargo build --locked --release -p forge-core
New-Item -ItemType Directory -Path '.local/bin' -Force | Out-Null
Copy-Item -LiteralPath 'target/release/forge-core.exe' -Destination '.local/bin/forge-core.exe'
./scripts/verify.ps1 -Suite All
./scripts/package.ps1 -Channel candidate
```

On the Windows development host with Docker instead of a native toolchain, run `./scripts/package.ps1 -Channel candidate -Docker` after setup. This builds Core, the renderer and the test-signed delivery. The fixture and observations are under `.local/qualification/release-*/`. Its key is generated in memory for one run and its local composite revision is synthetic. The qualified GitHub workflow supplies the pinned public trust anchor and its artifact output directory to the same command.

For the candidate-as-update-target rehearsal, run `node tests/release-windows.mjs --updates --candidate-target --manual-rollback`. Add `--docker` on the cross-build host. The harness packages the current release with the normal updater features and an ephemeral test anchor. It uses the same signed ZIP for first install and for an update from a separately compiled synthetic `0.0.0`. The test predecessor alone can select the isolated HTTPS service. The harness compares the installed manifest, signature, launcher-facing runtime files and exact package SHA-256. It also checks rejection of the wrong signed channel and verifies rollback and the project database. Use the ordinary `--updates` scenarios to exercise the current release as the source of an update.

The delivery includes the Windows ZIP, versioned setup executable, CycloneDX inventory, in-toto build statement, notes and SHA256SUMS. Electron and Chromium notices travel inside the ZIP. The ZIP includes the Git bindings, libgit2 and zlib notices under `notices/git`, production npm notices under `notices/npm`, and notices for resolved external Rust crates under `notices/cargo`. Packaging stops when a required notice is missing. The Rust notice index records crate versions and file hashes, and the SBOM points to each crate's directory. The Windows smoke checks both font licenses against their installed npm sources and verifies the Rust notice index in the installed slot against the locked resolution and file hashes. Review the corresponding source availability for bundled libraries before public distribution. The build statement records the commit, build-run identity, inputs and output digests. Its JSON attestation is build evidence. The detached signature independently authenticates the versioned manifest and its exact artifact.

## Qualified GitHub workflow

Run `./scripts/pre-push.ps1 -Base <base-sha> -Head <outgoing-sha>` from a clean checkout. Use `-Base root` for the initial commit and `-Docker` on the Windows cross-build host. Record the measured automated results alongside the seven-area review for the exact outgoing range.

1. Review the outgoing diff and record the seven Part 06 areas for the exact revision. Protect `main` and qualified tags. Configure the repository variable `FORGE_RELEASE_PUBLIC_KEY_HEX` with the Ed25519 public anchor. Configure the `forge-release-signing` environment with reviewer protection, qualified tag restrictions and the protected `FORGE_RELEASE_SIGNING_KEY` PKCS#8 PEM. The protected step passes the PEM through standard input to the signer with the secret excluded from the signer process environment. [GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
2. Confirm the version in `package.json`, both lockfiles, the workspace manifest, and release notes. Create `forge-v<version>` at the intended remote `main` commit. Run `node scripts/qualified-release-ref.mjs refs/tags/forge-v<version>` after pushing the checked tag to verify the remote and checkout. Plain `v<version>` tags run verification only.
3. The qualified tag builds the ZIP once. The unprivileged Windows job verifies those bytes with a disposable test key and launcher. The candidate launcher and ZIP keep the production public anchor. Save the successful candidate run ID and SHA-256. Confirm rights for the distributed files and retain the licence evidence.
4. Draft `known-problems-report.json` from the candidate's unsigned manifest. Review every active ID from the pinned catalog. Record verifiable evidence for PASS. For N/A, record the verified profile, relevant components and reason. Set REL-06 to `UNKNOWN` with `deferred_until` set to `signed-artifact`. Set REL-12 to `UNKNOWN` with `deferred_until` set to `pre-publication` when a published Stable predecessor exists. For a first Stable release, use N/A with a public release-history reference. Every gate that accepts this exception checks that history for a published Forge Stable release. A candidate tag alone does not count as a published release. Set REL-09 and TRUST-03 to `UNKNOWN` with `deferred_until` set to `release-ready`. For each deferred row, give the reason and a public reference to the verification procedure. Keep only public evidence references in the report because it travels through a workflow input and into the release bundle.
5. Dispatch **Record Forge candidate review** on the same qualified tag with the reviewed report and candidate run ID. Wait for a successful run with the `forge-known-problems-review` artifact. This read-only workflow validates the exact ZIP, provenance, smoke results and Part 12 pre-signing report.
6. Dispatch **Prepare signed Forge release** on the same tag with the successful candidate and review run IDs. Its read-only gate checks the successful Verify workflow for the exact `main` commit. The protected signer matches the key to the embedded anchor and signs the approved release manifest. A Windows job with no signing key assembles the offline Inno Setup wizard from the exact verified manifest, signature, native bootstrap and ZIP. It tests a selected path, shortcuts and uninstall. The independent verification job checks the approved bytes, detached signature, installer receipt and exact final asset inventory. It records REL-06 as PASS and uploads the reports in `forge-signed-release-review`. Download `forge-staged-signed-delivery` from that successful run.

Run the report commands from the checked release revision, with the downloaded candidate in `candidate/`. The draft contains `UNKNOWN` for every entry so it can be opened and filled before dispatch.

```powershell
node scripts/release-policy.mjs draft candidate/forge-release.unsigned.json |
  Set-Content -Encoding utf8 known-problems-report.json
```

After filling the reviewed rows, check that the report contains only the public schema and HTTPS evidence references without credentials or query strings. Keep local paths in the local operations journal.

```powershell
node scripts/release-policy.mjs public-report known-problems-report.json
if ($LASTEXITCODE -ne 0) { throw 'Check the public evidence references before dispatch.' }
$candidateRun = Read-Host 'Successful candidate run ID'
$tag = (Get-Content -Raw -LiteralPath candidate/forge-release.unsigned.json | ConvertFrom-Json).tag
gh workflow run release-review.yml --repo psewdon1m/forge --ref $tag `
  --raw-field "candidate_run_id=$candidateRun" --field "report=@known-problems-report.json"
```

Submit the last command after the report review. The workflow dispatch field has the GitHub payload limit, so link to evidence rather than embedding logs. [GitHub Actions dispatch inputs](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow#defining-inputs-for-manually-triggered-workflows) · [GitHub CLI workflow run](https://cli.github.com/manual/gh_workflow_run).

The first public release also requires F08 acceptance and an independently authenticated first-install executable. Enable GitHub immutable releases before publishing. Retain the exact previous signed bundle and its evidence for the supported rollback window and record the expiry before promotion.

## Compatibility before publication

Work from the successful signing run. Keep the extracted `forge-staged-signed-delivery` and `forge-signed-release-review` directories separate. Verify the previous published bundle and install it in an isolated standard-user Windows profile for each supported source version, including the immediate predecessor. Open Forge through its installed launcher. Use only synthetic or copied test data in these profiles.

Run these commands from a PowerShell window under that same standard-user account. Set `$delivery` to the absolute staged delivery directory. Choose a new absolute `$backup` path outside the installation. The installed helper verifies the selected signature with its installed trust and checks the same version, project schema, Windows build and digest limits used by Stable.

```powershell
$installation = Join-Path $env:LOCALAPPDATA 'Forge/Installation'
$active = & (Join-Path $installation 'Forge Launcher.exe') status | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Could not verify the installed source version.' }
$helper = Join-Path $installation "slots/$($active.slot)/forge-update-helper.exe"
$manifestPath = Join-Path $delivery 'forge-release.json'
$signaturePath = Join-Path $delivery 'forge-release.sig'
$candidate = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
$package = Join-Path $delivery "forge-$($candidate.version)-windows-x64.zip"
$request = @{version=$candidate.version; packageSha256=$candidate.artifact.sha256; backupPath=$backup} |
  ConvertTo-Json -Compress
$job = $request | & $helper stage-local-update $manifestPath $signaturePath $package | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $job.phase -cne 'staged' -or
    $job.targetPackageSha256 -cne $candidate.artifact.sha256) {
  throw 'The installed source version could not stage this signed archive.'
}
```

If the signed delivery includes a reviewed key transition, provide its document and detached signature as the last two arguments. Open **Settings → Updates** and select **Continue installation**. Choose the backup ZIP prepared by this job. Verify the activated version and project state, then roll back through Settings and verify the original version and data. Record the previous version, both package digests, signing run, results and public evidence for each source version. Copy the signed-phase report to a separate working file and complete REL-12 with those results. For the first release with no predecessor, preserve the reviewed N/A. The same stage and activation path can be rehearsed locally with `node tests/release-windows.mjs --committed --updates --candidate-target --manual-rollback --local-update` and a test-signed package.

Before making the draft public, run this check from the qualified checkout with the separate working report and both extracted artifact directories. It verifies the package hashes against the signing run and checks the completed compatibility evidence while REL-09 and TRUST-03 still await external verification.

```powershell
node scripts/verify-release-promotion.mjs pre-publication $report $signedReview $delivery
if ($LASTEXITCODE -ne 0) { throw 'Pre-publication qualification failed.' }
```

## External verification and Stable promotion

Forge 0.0.13 and later publish a versioned Metadata Runtime ZIP, `forge-metadata-runtime.json` and its detached `.sig`. The canonical component descriptor inside the signed application ZIP binds the Metadata ZIP size and SHA-256 to the same version and commit. Install from the full Windows wizard for an offline installation or an offline upgrade. The wizard supplies both ZIPs to the native verifier before the new slot is activated. After an update that stages only the application ZIP, Forge downloads the exact companion from the versioned GitHub release and the native helper verifies it before extraction. The component has its own SBOM, provenance and notices inside the ZIP.

Create a GitHub draft from the exact staged signed delivery. Run these commands from the extracted `forge-staged-signed-delivery` directory. The manifest, signature, bootstrap and ZIP come from the same approved build.

Forge 0.0.19 and later also publish the Scheme web bundle, its manifest and its detached signature. Kernel selects Scheme updates by the separate version in `packages/scheme-editor/package.json`. Increment that version when the published Scheme bundle changes.

```powershell
$manifest = Get-Content -Raw -LiteralPath forge-release.json | ConvertFrom-Json
$tag = $manifest.tag
$version = $manifest.version
$assets = @(
  "Forge-Installer-$version.exe", "Forge-Setup-$version.exe", "forge-$version-windows-x64.zip",
  'forge-release.json', 'forge-release.sig', 'forge-sbom.cdx.json',
  'forge-build-provenance.json', 'forge-package-smoke.json',
  'known-problems-report.json', 'release-notes.md', 'SHA256SUMS'
)
if ([version]$version -ge [version]'0.0.19') {
  $assets += @('forge-scheme-web.json.gz', 'forge-scheme-web.json', 'forge-scheme-web.sig')
}
if (Test-Path -LiteralPath 'forge-metadata-runtime.json') {
  $assets += @("forge-$version-metadata-windows-x64.zip", 'forge-metadata-runtime.json', 'forge-metadata-runtime.sig')
}
gh release create $tag @assets --repo psewdon1m/forge --verify-tag --draft --prerelease --notes-file release-notes.md
```

Confirm the draft's assets and their SHA-256 against the staged delivery and complete the pre-publication check. Publish the draft with the prerelease flag still set. GitHub locks the assets and tag upon immutable publication. Forge Stable skips prereleases, so the exact published files can be checked anonymously before operators promote them. [GitHub immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases).

```powershell
gh release edit $tag --repo psewdon1m/forge --draft=false --prerelease
```

On supported Windows 11 x64, use PowerShell 7 from an isolated standard-user account with no existing Forge installation. A separate Windows installation or VM is optional. Use `signed-verification.json` downloaded separately from the successful signing run to establish the expected file hashes, tag and commit. Download the files anonymously from their versioned release URLs. Authenticate the setup executable before running it. Start in an empty download directory with `signed-verification.json` copied from Actions, and set `$tag` and `$assets` as in the draft step. Use an authenticated GitHub CLI that supports `gh release verify` and `gh release verify-asset`. [GitHub CLI asset verification](https://cli.github.com/manual/gh_release_verify-asset).

```powershell
$repo = 'psewdon1m/forge'
$review = Get-Content -Raw -LiteralPath signed-verification.json | ConvertFrom-Json -AsHashtable
$release = Invoke-RestMethod "https://api.github.com/repos/$repo/releases/tags/$tag"
$commit = Invoke-RestMethod "https://api.github.com/repos/$repo/commits/$tag"
if ($review.tag -cne $tag -or $release.tag_name -cne $tag -or $release.draft -or
    !$release.prerelease -or $release.immutable -ne $true -or $commit.sha -cne $review.revision) {
  throw 'Forge must be public, immutable and pre-release during external verification.'
}
if (Compare-Object $assets $review.checkedFiles.Keys -CaseSensitive) {
  throw 'Approved assets differ from the runbook inventory.'
}
if (Compare-Object $assets ($release.assets | Where-Object state -eq 'uploaded' | Select-Object -ExpandProperty name) -CaseSensitive) {
  throw 'Uploaded release assets differ from the approved inventory.'
}
foreach ($asset in $assets) {
  Invoke-WebRequest "https://github.com/$repo/releases/download/$tag/$asset" -OutFile $asset
  $download = Get-Item -LiteralPath $asset
  if ($download.Length -ne $review.fileSizes[$asset] -or
      (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant() -cne $review.checkedFiles[$asset]) {
    throw "The downloaded asset differs from the signed delivery: $asset"
  }
}
gh release verify $tag --repo $repo
if ($LASTEXITCODE -ne 0) { throw 'Release attestation verification failed.' }
foreach ($executable in @("Forge-Installer-$version.exe", "Forge-Setup-$version.exe")) {
  gh release verify-asset $tag $executable --repo $repo
  if ($LASTEXITCODE -ne 0) { throw "The attestation does not authenticate $executable." }
}
```

Run the verified installer wizard. Choose a local NTFS folder and verify the resulting Start menu and selected desktop shortcuts. Record the exact Windows build, runtime observations, and the configured DOCX and PDF editors with their open, edit and import results. Check that this installation starts and opens a project offline. Use **Check for updates** and record that the public Stable channel skips this prerelease.

The Windows candidate smoke records installation from the local delivery. For isolated installer evidence, run `tests/windows-installer.ps1 -RequireOffline` with the exact installer, version and package SHA-256 in a disposable Windows profile on a VM with networking disabled. The script checks for active non-loopback adapters before installation and at installer and removal checkpoints, and records the installer and package digests. Record the subsequent offline app launch and project opening as a separate observation.

The local Privacy Pipeline qualification can close the isolated graphical offline installer check as `WAIVED` when an isolated Windows x64 environment is technically unavailable. Use `tests/windows-installer.ps1 -RequireOffline -OfflineIsolationExceptionReason <reason> -NativeInstallEvidence <native-install-preflight.json>` with the exact `-Installer`, `-Version` and `-PackageSha256`. The evidence must identify the same revision, package and installer and record a successful native installation. Save the JSON result alongside the local qualification report. The exception path runs before any installation or profile modifications and preserves the independent signature, update, rollback, launch, and stability checks. The public Stable promotion procedure uses its own required evidence below.

On the same supported Windows host, use isolated standard-user profiles to qualify the F07 lifecycle on the exact checked-out revision with the isolated test-signed deliveries. Use the candidate-target scenario for a successful Settings update from the test predecessor to the target version using the same local package as first install, then restore the original project from its backup and check manual rollback. Test automatic rollback and interruption using the matching disposable successor fixtures. To use the cross-build toolchain, run `./scripts/build-core-windows-dev.ps1` in place of the native Core build and copy, and add `--docker` to the Node commands.

```powershell
./scripts/setup.ps1
cargo build --locked --release -p forge-core
New-Item -ItemType Directory -Path '.local/bin' -Force | Out-Null
Copy-Item -LiteralPath 'target/release/forge-core.exe' -Destination '.local/bin/forge-core.exe'
node tests/release-windows.mjs --committed --updates --candidate-target --manual-rollback
node tests/release-windows.mjs --committed --updates --failed-startup
node tests/release-windows.mjs --committed --updates --interrupted-startup
node tests/release-windows.mjs --committed --updates --manual-rollback --rollback-crashes
```

Require exit code 0 for each run. Retain each `observations.json` and relevant logs under `.local/qualification/release-*/`. Label the production-signed delivery results and isolated test-signed lifecycle results in the evidence. For later releases, retain the exact compatibility evidence recorded before publication. Retain the original ZIP for recovery and record the tested retention window separately.

Create `windows-qualification.json` after those checks pass. Set `schemaVersion` to `1`, `profile` to `standard-user` and `platform` to `windows-x64`. Set `windowsBuild` to the integer build reported by Windows and `releaseId` to the numeric public GitHub release ID. Copy `tag`, `revision`, `packageSha256`, `setupSha256` and `installerSha256` from `signed-verification.json`. Give each `checks` entry an object with `status` set to `PASS` and `evidence` set to a public HTTPS reference without credentials or a query string.

| `checks` key | Evidence to retain |
| --- | --- |
| `verifiedFirstInstall` | Public installer attestation, exact delivery hashes and installed version |
| `offlineLaunchAndProject` | Offline launch and project opening from the authenticated installation |
| `stableIgnoresPrerelease` | Fresh native Stable query before promotion |
| `compatibleUpdateFromSettings` | Settings update from the compatible predecessor and observed healthy activation |
| `backupAndRestore` | Backup ZIP and project state verified during recovery |
| `automaticRollback` | Failed startup followed by automatic recovery of the previous version and project |
| `interruptedActivationRecovery` | Restart and recovery after interruption during activation |
| `manualRollback` | Settings rollback to the prior version with the original backup |
| `interruptedRollbackRecovery` | Recovery after interruption during manual rollback |
| `registeredDocxAndPdfEditors` | Both editor workflows and the installed editor names and versions |

Start the final Part 12 report from the working report used before publication. For REL-09 and TRUST-03, record the external evidence, change the status to `PASS` and remove `deferred_until`. Preserve the previously reviewed rows. Dispatch **Promote qualified Forge release to Stable** with this report, the Windows standard-user receipt and the successful signing run ID.

```powershell
node scripts/release-policy.mjs public-report known-problems-report.json
if ($LASTEXITCODE -ne 0) { throw 'Check the public evidence references before dispatch.' }
$signedRun = Read-Host 'Successful signing and independent verification run ID'
gh workflow run promote-release.yml --repo psewdon1m/forge --ref $tag `
  --raw-field "signed_run_id=$signedRun" --field "report=@known-problems-report.json" `
  --field "windows_qualification=@windows-qualification.json"
```

The read-only qualification job repeats the anonymous download checks and GitHub attestation verification. It binds the final report and the Windows receipt to the immutable release ID, signing run and file hashes. After qualification, a separate job promotes that release, verifies public Stable metadata and links the retained report and its SHA-256 in the release notes. If publication succeeded and a job failed during its final check, rerun the failed promotion job on the same run. It accepts an already-promoted release only when the notes contain that exact approval.

Save `forge-stable-qualification` outside Actions before its 90-day retention expires. The immutable `known-problems-report.json` release asset preserves the reviewed pre-signing snapshot and its deferred rows. The completed report is in `forge-stable-qualification`. Finally, use fresh **Check for updates** in the authenticated current installation to verify **Up to date** and record the release URL, version, digest and outcome in the release evidence.

## First installation and stopping a release

Double-click the verified `Forge-Installer-<version>.exe`. Setup installs for the current user. Choose a folder reserved for Forge on a writable NTFS drive. Its `Installation` subfolder holds the program and update slots. The adjacent `Profile` subfolder holds your application settings. Windows Installed Apps can uninstall the program and its shortcuts while retaining the profile. Store projects outside the managed `Installation` subfolder.

To upgrade or reinstall in place, close Forge and use the existing installation folder. Setup verifies the signing key and the version. For an upgrade it saves the rollback ZIP in `Backups` under the selected folder, verifies the candidate startup and activates the new slot. Select that ZIP in **Settings → Updates** to roll back. Reinstalling the same release restores the runtime files and retains the active slot, profile and rollback state.

Choose **Settings → Uninstall Forge** to remove program files, settings, site data, logs and shell registration. Forge closes before cleanup. Project folders and supported project backups remain at their original paths.

For scripted first installation, use the versioned bootstrap from the same verified delivery.

```powershell
$version = (Get-Content -Raw -LiteralPath forge-release.json | ConvertFrom-Json).version
& "./Forge-Setup-$version.exe" install ./forge-release.json ./forge-release.sig "./forge-$version-windows-x64.zip"
& (Join-Path $env:LOCALAPPDATA 'Forge/Installation/Forge Launcher.exe') status
& (Join-Path $env:LOCALAPPDATA 'Forge/Installation/Forge Launcher.exe')
```

Use `forge-update-helper.exe verify-release MANIFEST SIGNATURE ZIP` to check a staged package. For a preapproved key transition, append the transition JSON and its detached signature to the verify or install command. See the [manifest and trust contract](../contracts/release-manifest-v1.md).

If setup is interrupted before the first active slot is published, run the same verified install command again. Under the installation lock, setup reads its pending slot record, removes the interrupted slot and retries the signed package. Keep the original delivery until `status` reports the expected version and the launcher opens Forge.

If the candidate digest, signature, tag, provenance or runtime fails, stop before promotion. Retain the failure evidence and remove only the affected unpublished staging delivery after approval. Publish a correction under a new qualified version if the affected release was already public. If a release key may be exposed, freeze signing and discovery immediately, restrict access to the affected environment and preserve the relevant audit evidence. Resume through a trust transition authenticated with an anchor that remains trustworthy or a separately authenticated replacement bootstrap.
