import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { bootstrapName, candidateDeliveryFiles, canonical, fileDigest, manifestFor, metadataRuntimeDescriptor, metadataRuntimeName,
  metadataRuntimeRequired, packageName, schemeRequired, verifySchemeManifest } from './release-format.mjs';
import { gate, loadCatalog, validatePublicPart12Report, verifyFirstReleaseApplicability } from './release-policy.mjs';
import { officeDescriptorName, validOfficeDescriptor } from '../apps/desktop/office-runtime-contract.mjs';

const [delivery, reportFile, approvalDir, version, commitSha, runId] = process.argv.slice(2);
if (process.argv.length !== 8 || !/^\d{1,20}$/.test(runId)) throw new Error('Expected candidate paths, version, commit and run');
const anchor = process.env.FORGE_RELEASE_PUBLIC_KEY_HEX;
if (!/^[0-9a-f]{64}$/.test(anchor ?? '')) throw new Error('Expected the pinned release public key');
const publicKeySha256 = createHash('sha256').update(Buffer.from(anchor, 'hex')).digest('hex');
const read = name => readFile(path.join(delivery, name), 'utf8');
const digest = name => fileDigest(path.join(delivery, name));

const zip = packageName(version);
const setup = bootstrapName(version);
const notes = await read('release-notes.md');
const manifest = await manifestFor({ version, commitSha, packagePath: path.join(delivery, zip), notes });
if (await read('forge-release.unsigned.json') !== canonical(manifest)) throw new Error('Unsigned manifest does not describe the exact bundle');
const smoke = JSON.parse(await read('forge-package-smoke.json'));
const setupSha256 = await digest(setup);
if (Object.hasOwn(smoke, 'delivery') || smoke.outcome !== 'PASS' || smoke.candidateCommitIsFixture !== false || smoke.candidateCommit !== commitSha ||
    smoke.version !== version || smoke.packageSha256 !== manifest.artifact.sha256 || smoke.setupSha256 !== setupSha256 ||
    smoke.installedFromLocalDelivery !== true || smoke.launchedExactSlotAndCreatedLocalProject !== true) {
  throw new Error('Candidate smoke evidence is missing or does not match this package');
}
let metadataRuntime;
if (metadataRuntimeRequired(version)) {
  const name = metadataRuntimeName(version);
  const descriptor = await read(metadataRuntimeDescriptor);
  const bytes = (await stat(path.join(delivery, name))).size;
  metadataRuntime = { schemaVersion: 1, version, commitSha, bytes, sha256: await digest(name) };
  const archive = path.join(delivery, zip);
  const embedded = basename => {
    const member = 'resources/bin/' + basename;
    return (process.platform === 'win32' ? execFileSync('tar.exe', ['-xOf', archive, member], { maxBuffer: 4096 })
      : execFileSync('unzip', ['-p', archive, member], { maxBuffer: 4096 })).toString();
  };
  const office = JSON.parse(embedded(officeDescriptorName));
  if (!validOfficeDescriptor(office) || office.commitSha !== commitSha || smoke.officeRuntimeSha256 !== office.sha256) {
    throw new Error('Office runtime differs from the exact installed candidate');
  }
  if (bytes < 1 || bytes > 512 * 1024 * 1024 || descriptor !== canonical(metadataRuntime) || embedded('metadata-runtime.json') !== descriptor ||
      smoke.metadataRuntimeSha256 !== metadataRuntime.sha256 || canonical(smoke.installedMetadataScenarios ?? []) !==
        canonical(['inspection', 'yolox', 'owlvit', 'fullVideo', 'c2pa', 'whisper', 'binaryUsd', 'cleanerSignalSaver',
          'offlineBilingualOcr', 'redactionQr', 'redactionDrafts', 'redactionSourceChangedDuringRender', 'redactionSuggestions',
          'verifiedRasterProfiles', 'redactionAnimation',
          'highBitTiff', 'avifGrid', 'heicGrid', 'heifPqToSdr', 'heifHlgToSdr', 'heifHlgLarge', 'jpegGainMap', 'cleanerJpegAppearance', 'semanticPolicyRelease',
          'semanticReceiptActorLinkability', 'semanticLocalLayout', 'photoshopMergedTransparency',
          'objStaticGeometry', 'objArchiveMaterials', 'fbxStaticGeometry', 'usdStaticGeometry', 'inspectorPdfCoverage', 'inspectorSpeechCoverage',
          'inspectorPngInventory', 'inspectorApngInventory', 'inspectorPhotoshopInventory', 'inspectorHeifInventory', 'inspectorExrInventory', 'inspectorWebpInventory', 'inspectorThumbnailAppearance',
          'inspectorPdfCoveringFills', 'inspectorPdfParserAgreement', 'inspectorPngParserAgreement', 'inspectorLinkability', 'inspectorSourceBinding', 'inspectorReaderCoverage', 'inspectorProtectedFields', 'inspectorStructureLimits',
          'inspectorSpreadsheetLiteral', 'inspectorAutomaticMatrix', 'verifiedSaverPdfForms', 'cleanerSavedWordPreview'])) {
    throw new Error('Metadata runtime differs from the exact installed candidate');
  }
}
if (schemeRequired(version)) await verifySchemeManifest(delivery, manifest.tag, commitSha);
const files = candidateDeliveryFiles(version, Boolean(metadataRuntime));
const checksums = new Map(await Promise.all(files.map(async name => [name, await digest(name)])));
const expected = files.map(name => checksums.get(name) + '  ' + name + '\n').join('');
if (await read('SHA256SUMS') !== expected) throw new Error('Candidate checksums do not match the release files');
const provenance = JSON.parse(await read('forge-build-provenance.json'));
if (provenance.predicate?.source?.commitSha !== commitSha || provenance.predicate?.builder?.run !== runId ||
    provenance.predicate?.releasePublicKeySha256 !== publicKeySha256 ||
    provenance.subject.length !== files.length - 1 || !files.slice(0, -1).every(name =>
      provenance.subject.some(subject => subject.name === name && subject.digest?.sha256 === checksums.get(name)))) {
  throw new Error('Candidate provenance, run or pinned key does not match');
}
const { ids } = await loadCatalog();
const report = JSON.parse(await readFile(reportFile, 'utf8'));
const noStablePredecessor = await verifyFirstReleaseApplicability(report);
gate(report, { tag: manifest.tag, revision: commitSha, packageSha256: manifest.artifact.sha256 }, ids, { phase: 'pre-signing', noStablePredecessor });
validatePublicPart12Report(report);
await mkdir(approvalDir);
await copyFile(reportFile, path.join(approvalDir, 'known-problems-report.json'));
await writeFile(path.join(approvalDir, 'approval.json'), canonical({
  tag: manifest.tag, version, commitSha, runId, publicKeySha256,
  ...(metadataRuntime ? { metadataRuntime } : {}),
  checksums: Object.fromEntries(checksums),
  manifestSha256: await digest('forge-release.unsigned.json'),
  smokeSha256: await digest('forge-package-smoke.json'),
  reportSha256: await fileDigest(reportFile),
}), { flag: 'wx' });
