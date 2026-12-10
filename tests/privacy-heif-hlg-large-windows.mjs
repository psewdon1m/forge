import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { encodeLargeHlgHevc, heicHdrSingle } from './privacy-avif-grid-fixture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const bin = active && path.join(installation, 'slots', active.slot, 'resources', 'bin');
const executable = bin ? path.join(bin, 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
const ffmpeg = bin ? path.join(bin, 'metadata-tools', 'ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
assert(executable && ffmpeg);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-hlg-large-'));
const title = 'Large HLG qualification';
const project = path.join(run, title);
const input = path.join(project, 'input');
const output = path.join(project, 'output');
const side = 4000;
const codeValue = 512;
const core = new CoreClient(executable);
let revision;

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function portal(type, payload, x) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label: type, position: { x, y: 20 }, content: {
    kind: 'portal', typeId: `forge.${type}`, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function connect(source, output, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: source, portId: output }, target: { nodeId: target, portId: input } });
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  await mkdir(input);
  await mkdir(output);
  const sample = await encodeLargeHlgHevc(ffmpeg, path.join(run, 'large-hlg.mp4'), side, codeValue);
  const original = heicHdrSingle(sample, { hdr: 'hlg', fullRange: true, staticPeak: 2000 });
  const originalPath = path.join(input, 'large-hlg.heic');
  await writeFile(originalPath, original);
  const sources = await portal('directory', { folder: ['input'] }, 0);
  const cleaner = await portal('metadata-cleaner', { config: { cleanerOptionsSchemaVersion: 2, mode: 'uncompromising' } }, 310);
  const saver = await portal('saver', { config: { folder: 'output', requireVerification: true, policyId: 'privacy.strict-raster.v1',
    policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' } }, 620);
  await connect(sources, 'files', cleaner, 'files');
  await connect(cleaner, 'files', saver, 'files');
  await connect(cleaner, 'signal', saver, 'trigger');
  const start = performance.now();
  const result = await request({ kind: 'runMetadataCleaner', targetId: cleaner, operationId: randomUUID() });
  const renderSeconds = (performance.now() - start) / 1000;
  assert.deepEqual([result.cleaned, result.failed], [1, 0], JSON.stringify(result));
  assert.equal(await request({ kind: 'publishVerifiedExport', targetId: saver, operationId: randomUUID(),
    baseRevision: revision, destination: output }), 1);
  const png = await readFile(path.join(output, 'publication', 'file-0001.png'));

  // A neutral HLG value uses the scalar BT.2100 reference EOTF.
  const hlg = codeValue / 1023;
  const luminance = 10 * ((Math.exp((hlg - 0.55991073) / 0.17883277) + 0.28466892) / 12) ** 1.2;
  const a = -0.09 * 9 / 9.49;
  const b = 4.09 / 9;
  const tone = (b + 0.3) ** 2 / (b - a) * (luminance + a) / (luminance + b);
  const gray = Math.round(255 * (1.055 * tone ** (1 / 2.4) - 0.055));
  const row = Buffer.alloc(side * 3, gray);
  const hash = createHash('sha256');
  for (let y = 0; y < side; ++y) hash.update(row);
  const decoded = spawnSync(nativeToolPath(executable), ['--verify-privacy-png', String(side), String(side), hash.digest('hex')],
    { input: png, timeout: 30_000, windowsHide: true });
  assert.ifError(decoded.error);
  assert.equal(decoded.status, 0, decoded.stderr.toString());
  assert.equal(JSON.parse(decoded.stdout).sha256, createHash('sha256').update(png).digest('hex'));
  assert.deepEqual(await readFile(originalPath), original);
  console.log(JSON.stringify({ outcome: 'PASS', installed: Boolean(bin), run, width: side, height: side, gray, renderSeconds }));
} finally {
  core.close();
}
