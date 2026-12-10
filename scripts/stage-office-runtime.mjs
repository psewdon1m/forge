import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGzip } from 'node:zlib';
import { canonical, fileDigest } from './release-format.mjs';
import { officeArchiveName, officeDescriptorName, validOfficeDescriptor } from '../apps/desktop/office-runtime-contract.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const imageDigest = /^sha256:([a-f0-9]{64})$/u;
const configMember = /^(?:blobs\/sha256\/([a-f0-9]{64})|([a-f0-9]{64})\.json)$/u;
const docker = (args, options = {}) => execFileSync('docker', args, { windowsHide: true, timeout: 240_000, ...options });

function archiveIdentities(archive) {
  const tar = process.platform === 'win32' ? 'tar.exe' : 'tar';
  const member = name => execFileSync(tar, ['-xOf', archive, name], { windowsHide: true, maxBuffer: 128 * 1024,
    timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] });
  const legacy = JSON.parse(member('manifest.json'));
  const record = legacy?.[0];
  const config = configMember.exec(record?.Config ?? '');
  if (legacy?.length !== 1 || !config || (record.RepoTags != null && record.RepoTags.length !== 0)) {
    throw new Error('Expected a single untagged Office image archive');
  }
  const configHash = config[1] ?? config[2];
  const imageConfig = checkedBlob(record.Config, configHash);
  if (imageConfig.os !== 'linux' || imageConfig.architecture !== 'amd64' || imageConfig.config?.User !== '65532:65532' ||
      JSON.stringify(imageConfig.config?.Entrypoint) !== '["/usr/local/bin/forge-privacy-office"]') {
    throw new Error('Office archive has an unexpected platform, user or entry point');
  }

  function checkedBlob(name, sha256) {
    const blob = member(name);
    if (createHash('sha256').update(blob).digest('hex') !== sha256) throw new Error('Office image blob digest changed');
    return JSON.parse(blob);
  }
  const ids = [configHash];
  let index;
  try { index = member('index.json'); }
  catch (error) {
    if (error.status !== 1 && error.status !== 2) throw error;
    return ids; // Docker archives made by the classic image store have only manifest.json.
  }
  const { manifests } = JSON.parse(index);
  const root = manifests?.length === 1 && imageDigest.exec(manifests[0].digest ?? '');
  if (!root) throw new Error('Expected one Office OCI image');
  const manifest = checkedBlob('blobs/sha256/' + root[1], root[1]);
  const platform = manifest.manifests?.filter(item => item.platform?.os === 'linux' && item.platform?.architecture === 'amd64');
  const selected = platform?.length === 1 && imageDigest.exec(platform[0].digest ?? '');
  const image = selected ? checkedBlob('blobs/sha256/' + selected[1], selected[1]) : manifest;
  if (image.config?.digest !== `sha256:${configHash}`) throw new Error('Office OCI platform differs from its Docker manifest');
  return [...new Set([root[1], ...(selected ? [selected[1]] : []), ...ids])];
}

export async function buildOfficeRuntime(output, commitSha, image) {
  if (!/^[a-f0-9]{40}$/u.test(commitSha ?? '')) throw new Error('Expected an exact Office runtime source revision');
  await mkdir(output);
  const client = process.platform === 'win32' ? ['--host', 'npipe:////./pipe/dockerDesktopLinuxEngine'] : [];
  const source = path.join(root, 'resources', 'privacy-office');
  if (!image) {
    image = `forge-privacy-office-build:${commitSha}`;
    docker([...client, 'buildx', 'build', '--load', '--provenance=false', '--sbom=false', '--platform', 'linux/amd64',
      '--file', path.join(source, 'Containerfile'), '--tag', image, source], { stdio: 'inherit' });
  }
  const id = docker([...client, 'image', 'inspect', image, '--format', '{{.Id}}'], { encoding: 'utf8' }).trim();
  if (!imageDigest.test(id)) throw new Error('Could not determine the immutable Office image ID');
  const archive = path.join(output, officeArchiveName);
  const child = spawn('docker', [...client, 'image', 'save', id], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(180_000) });
  try {
    const [_, [code]] = await Promise.all([
      pipeline(child.stdout, createGzip({ level: 9 }), createWriteStream(archive, { flags: 'wx' })), exited,
    ]);
    if (code !== 0) throw new Error('Could not export the Office image');
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); }
  const imageIds = archiveIdentities(archive);
  if (!imageIds.includes(id.slice(7))) throw new Error('Office archive does not identify the saved image');
  const descriptor = { schemaVersion: 1, commitSha, bytes: (await stat(archive)).size,
    sha256: await fileDigest(archive), imageIds };
  if (!validOfficeDescriptor(descriptor)) throw new Error('The Office runtime exceeds the supported delivery budget');
  await writeFile(path.join(output, officeDescriptorName), canonical(descriptor), { flag: 'wx' });
  return descriptor;
}

export async function stageOfficeRuntime(source, directory, signedBin, commitSha) {
  const bytes = await readFile(path.join(source, officeDescriptorName));
  const descriptor = JSON.parse(bytes);
  if (!validOfficeDescriptor(descriptor) || descriptor.commitSha !== commitSha) {
    throw new Error('Office runtime does not match the application release');
  }
  const archive = path.join(directory, officeArchiveName);
  await copyFile(path.join(source, officeArchiveName), archive);
  if ((await stat(archive)).size !== descriptor.bytes || await fileDigest(archive) !== descriptor.sha256 ||
      JSON.stringify(archiveIdentities(archive)) !== JSON.stringify(descriptor.imageIds)) {
    throw new Error('Office image archive does not match its reviewed descriptor');
  }
  await writeFile(path.join(signedBin, officeDescriptorName), canonical(descriptor), { flag: 'wx' });
  return descriptor;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [output, commitSha, image] = process.argv.slice(2);
  if (!output || process.argv.length > 5) throw new Error('Use stage-office-runtime.mjs DIRECTORY REVISION [IMAGE]');
  console.log(await buildOfficeRuntime(path.resolve(output), commitSha, image));
}
