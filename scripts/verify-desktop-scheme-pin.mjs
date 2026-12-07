import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { commitFormat, releaseBase, schemeAssetName, schemeManifestDomain, schemeManifestName,
  schemeSignatureName, schemeVersion } from './release-format.mjs';

const catalog = 'https://api.github.com/repos/psewdon1m/forge/releases/tags/';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function get(url, maxBytes) {
  const options = { redirect: 'manual', signal: AbortSignal.timeout(20_000) };
  const headers = url.startsWith(catalog) && process.env.GH_TOKEN
    ? { Authorization: 'Bearer ' + process.env.GH_TOKEN } : undefined;
  let response = await fetch(url, { ...options, headers });
  if (url.startsWith(releaseBase + '/') && [301, 302, 303, 307, 308].includes(response.status)) {
    const location = new URL(response.headers.get('location') ?? '');
    if (!['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'].includes(location.origin) ||
        location.username || location.password) throw new Error('Unexpected Scheme release asset redirect');
    response = await fetch(location, options);
  }
  if (response.status === 404) return null;
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:') {
    throw new Error('Could not verify the published Scheme pin (HTTP ' + response.status + ')');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Published Scheme pin exceeds the size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function verifyDesktopSchemePin(directory, anchor) {
  const local = JSON.parse(await readFile(path.join(directory, schemeManifestName)));
  if (!schemeVersion.test(local.version ?? '') || !/^[a-f\d]{64}$/.test(anchor ?? '')) {
    throw new Error('Forge desktop requires a Scheme version and trusted release key');
  }
  let tag = 'scheme-v' + local.version;
  let metadata = await get(catalog + tag, 512 * 1024);
  if (!metadata && local.version === '0.0.3') {
    tag = 'forge-v0.0.22';
    metadata = await get(catalog + tag, 512 * 1024);
  }
  const release = metadata && JSON.parse(metadata);
  if (!release || release.tag_name !== tag || release.immutable !== true || release.draft !== false || release.prerelease !== false) {
    throw new Error('Forge desktop requires a published Stable Scheme pin for ' + local.version);
  }
  const asset = name => releaseBase + '/' + tag + '/' + name;
  const [bytes, signature] = await Promise.all([get(asset(schemeManifestName), 8192), get(asset(schemeSignatureName), 64)]);
  const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(anchor, 'hex').toString('base64url') } });
  if (!bytes || signature?.length !== 64 ||
      !verify(null, Buffer.concat([Buffer.from(schemeManifestDomain, 'ascii'), bytes]), key, signature)) {
    throw new Error('Published Scheme pin has an invalid manifest signature');
  }
  const pinned = JSON.parse(bytes);
  if (pinned.version !== local.version || pinned.releaseTag !== tag || !commitFormat.test(pinned.sourceRevision ?? '') ||
      pinned.format !== local.format || pinned.protocol !== local.protocol ||
      JSON.stringify(pinned.documentSchemas) !== JSON.stringify(local.documentSchemas) ||
      pinned.artifact?.name !== schemeAssetName || !Number.isInteger(pinned.artifact.size) ||
      pinned.artifact.size < 1 || pinned.artifact.size > 2 * 1024 * 1024) {
    throw new Error('Published Scheme pin has a different editor identity or host contract');
  }
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('cat-file', '-e', pinned.sourceRevision + '^{commit}');
  } catch {
    git('fetch', '--no-tags', '--depth=1', 'https://github.com/psewdon1m/forge.git', pinned.sourceRevision);
  }
  if (git('rev-parse', local.sourceRevision + ':packages/scheme-editor') !==
      git('rev-parse', pinned.sourceRevision + ':packages/scheme-editor')) {
    throw new Error('Forge desktop must compile the pinned Scheme source tree');
  }
  const pinnedAsset = await get(asset(schemeAssetName), pinned.artifact.size);
  const localAsset = await readFile(path.join(directory, schemeAssetName));
  if (pinnedAsset?.length !== pinned.artifact.size || digest(pinnedAsset) !== pinned.artifact.sha256 ||
      !gunzipSync(localAsset, { maxOutputLength: 4 * 1024 * 1024 })
        .equals(gunzipSync(pinnedAsset, { maxOutputLength: 4 * 1024 * 1024 }))) {
    throw new Error('Forge desktop Scheme differs from the pinned browser delivery. Qualify an updated Scheme version first.');
  }
  return { version: pinned.version, tag, sourceRevision: pinned.sourceRevision, browserSha256: pinned.artifact.sha256 };
}
