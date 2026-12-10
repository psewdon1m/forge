import { createHash, createPublicKey, sign } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const releaseBase = 'https://github.com/psewdon1m/forge/releases/download';
export const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
export const schemeVersion = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
export const commitFormat = /^[0-9a-f]{40}$/;
export const manifestDomain = 'forge.release.v1\0';
export const schemeManifestDomain = 'forge.scheme-web.v1\0';
export const schemeManifestName = 'forge-scheme-web.json';
export const schemeAssetName = schemeManifestName + '.gz';
export const schemeSignatureName = 'forge-scheme-web.sig';
export const metadataRuntimeDomain = 'forge.metadata-runtime.v1\0';
export const rotationDomain = 'forge.release-key-transition.v1\0';
export const helperVersion = readFileSync(new URL('../crates/forge-update-helper/helper-version.txt', import.meta.url), 'utf8').trim();

export const packageName = version => 'forge-' + version + '-windows-x64.zip';
export const bootstrapName = version => 'Forge-Setup-' + version + '.exe';
export const installerName = version => 'Forge-Installer-' + version + '.exe';
export const metadataRuntimeName = version => 'forge-' + version + '-metadata-windows-x64.zip';
export const metadataRuntimeDescriptor = 'forge-metadata-runtime.json';
export const metadataRuntimeSignature = 'forge-metadata-runtime.sig';

export function metadataRuntimeRequired(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return major > 0 || minor > 0 || patch >= 11;
}

export function hasWindowsInstaller(version) {
  // Releases before 0.0.5 were published with only the command-line bootstrap.
  const [major, minor, patch] = version.split('.').map(Number);
  return major > 0 || minor > 0 || patch >= 5;
}

export function schemeRequired(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return major > 0 || minor > 0 || patch >= 19;
}

export async function verifySchemeManifest(directory, tag, revision) {
  const bytes = await readFile(path.join(directory, schemeManifestName));
  const manifest = JSON.parse(bytes.toString('utf8'));
  const asset = path.join(directory, schemeAssetName);
  if (bytes.length > 8192 || manifest.format !== 'forge-scheme-web-v1' || !stableVersion.test(manifest.version) ||
      (tag.startsWith('scheme-v') && (!schemeVersion.test(manifest.version) ||
        manifest.version === '0.0.0' || tag !== 'scheme-v' + manifest.version)) ||
      manifest.releaseTag !== tag || manifest.sourceRevision !== revision || manifest.protocol !== 1 ||
      !Array.isArray(manifest.documentSchemas) || !manifest.documentSchemas.includes(1) ||
      manifest.artifact?.name !== schemeAssetName || manifest.artifact.size < 1 || manifest.artifact.size > 2 * 1024 * 1024 ||
      manifest.artifact.size !== (await stat(asset)).size || manifest.artifact.sha256 !== await fileDigest(asset)) {
    throw new Error('Scheme manifest does not describe the exact release artifact');
  }
  return bytes;
}

export function candidateDeliveryFiles(version, metadata = false) {
  return [packageName(version), bootstrapName(version), ...(metadata ? [metadataRuntimeName(version), metadataRuntimeDescriptor] : []),
    'forge-sbom.cdx.json', 'release-notes.md', ...(schemeRequired(version) ? [schemeAssetName, schemeManifestName] : []), 'forge-build-provenance.json'];
}

export function signedDeliveryFiles(version, metadata = false) {
  return [...candidateDeliveryFiles(version, metadata), 'forge-package-smoke.json', 'known-problems-report.json',
    'forge-release.json', 'forge-release.sig', ...(metadata ? [metadataRuntimeSignature] : []),
    ...(schemeRequired(version) ? [schemeSignatureName] : []),
    ...(hasWindowsInstaller(version) ? [installerName(version)] : []), 'SHA256SUMS'];
}

export function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isSafeInteger(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!value || typeof value !== 'object') throw new Error('Unsupported release JSON value');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

export async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function manifestFor({ version, commitSha, packagePath, notes }) {
  if (!stableVersion.test(version) || !commitFormat.test(commitSha)) throw new Error('Invalid release identity');
  if (!stableVersion.test(helperVersion)) throw new Error('Invalid updater compatibility version');
  const tag = 'forge-v' + version;
  return {
    product: 'forge', schemaVersion: 1, platform: 'windows-x64', channel: 'stable',
    version, tag, commitSha,
    dataPolicy: 'no-migration-v1',
    artifact: {
      url: releaseBase + '/' + tag + '/' + packageName(version),
      bytes: (await stat(packagePath)).size, sha256: await fileDigest(packagePath),
    },
    compatibility: {
      helperMin: helperVersion, helperMax: helperVersion, projectSchemaMin: 1, projectSchemaMax: 1, minimumWindowsBuild: 22000,
    },
    releaseNotes: notes.replaceAll('\r\n', '\n').trim(),
  };
}

export function signRecord(domain, data, privateKey) {
  const bytes = Buffer.from(canonical(data), 'utf8');
  return { bytes, signature: sign(null, Buffer.concat([Buffer.from(domain, 'ascii'), bytes]), privateKey) };
}

export function ed25519PublicHex(privateKey) {
  const key = createPublicKey(privateKey).export({ format: 'jwk' });
  if (key.kty !== 'OKP' || key.crv !== 'Ed25519') throw new Error('Expected an Ed25519 release signing key');
  return Buffer.from(key.x, 'base64url').toString('hex');
}
