import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { officeArchiveName, officeDescriptorName, validOfficeDescriptor } from './office-runtime-contract.mjs';

const run = promisify(execFile);
const commandLimits = { windowsHide: true, timeout: 5_000, maxBuffer: 4096 };
let pending;

function record(filename) {
  const entry = lstatSync(filename);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.size > 4096) throw new Error('Invalid runtime record');
  return readFileSync(filename);
}

export function releasedOfficeRuntime(resources) {
  try {
    const bin = path.join(resources, 'bin');
    const root = path.join(bin, 'metadata-tools', 'file-intelligence');
    const metadata = record(path.join(bin, 'metadata-runtime.json'));
    const descriptor = JSON.parse(record(path.join(bin, officeDescriptorName)));
    if (!validOfficeDescriptor(descriptor) || descriptor.commitSha !== JSON.parse(metadata).commitSha ||
        !metadata.equals(record(path.join(root, '.forge-runtime.json')))) return;
    return { ...descriptor, root };
  } catch { return undefined; }
}

async function inspectImage(command, client, env, ids) {
  for (const digest of ids) {
    const result = await run(command, [...client, 'image', 'inspect', '--format', '{{.Id}} {{.Os}} {{.Architecture}}', `sha256:${digest}`],
      { ...commandLimits, env }).catch(() => undefined);
    const match = /^sha256:([a-f0-9]{64}) linux amd64$/u.exec(result?.stdout.trim() ?? '');
    if (match && ids.includes(match[1])) return match[1];
  }
}

async function loadImage(command, client, env, runtime) {
  const server = await run(command, [...client, 'version', '--format', '{{.Server.Os}}'], { ...commandLimits, env });
  if (server.stdout.trim() !== 'linux') throw new Error('Office requires the local Linux engine');
  const root = await realpath(runtime.root);
  const expected = path.join(root, officeArchiveName);
  const archive = await realpath(expected);
  if (path.relative(expected, archive)) throw new Error('Unexpected Office archive path');
  const file = await open(archive, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size !== runtime.bytes) throw new Error('Office archive size changed');
    const bounds = { start: 0, end: before.size - 1, autoClose: false };
    const digest = createHash('sha256');
    let bytes = 0;
    for await (const chunk of file.createReadStream(bounds)) { bytes += chunk.length; digest.update(chunk); }
    const after = await file.stat();
    if (bytes !== runtime.bytes || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        digest.digest('hex') !== runtime.sha256) throw new Error('Office archive digest changed');

    const signal = AbortSignal.timeout(180_000);
    const child = spawn(command, [...client, 'image', 'load', '--quiet'], {
      signal, env, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
    });
    const exit = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    const [loaded, input] = await Promise.allSettled([exit, pipeline(file.createReadStream(bounds), child.stdin, { signal })]);
    if (loaded.value !== 0 || input.status !== 'fulfilled') throw new Error('The locally verified Office image could not be loaded');
  } finally { await file.close(); }
  const image = await inspectImage(command, client, env, runtime.imageIds);
  if (!image) throw new Error('Docker did not load an image covered by the Office descriptor');
  return image;
}

export async function ensureReleasedOfficeImage(command, client, env, runtime) {
  const image = await inspectImage(command, client, env, runtime.imageIds);
  if (image) return image;
  if (pending?.sha256 === runtime.sha256) return pending.promise;
  const load = { sha256: runtime.sha256, promise: loadImage(command, client, env, runtime) };
  pending = load;
  try { return await load.promise; }
  finally { if (pending === load) pending = undefined; }
}
