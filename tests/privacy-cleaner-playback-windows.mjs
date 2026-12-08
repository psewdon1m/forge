import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-cleaner-playback-'));
const title = 'Verified animation playback';
const project = path.join(run, title);
const sources = path.join(project, 'sources');
const unsafe = path.join(project, 'unsafe');
const core = new CoreClient(executable);
const raster = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
const animation = { requireVerification: true, policyId: 'privacy.verified-animations.v1',
  policyDigest: '7af0c1d687488798f2d4cbb118dec207ae2b9fbc94da12b6a656cefe18070a40' };
const settings = (mode, preserveAnimation) => ({ cleanerOptionsSchemaVersion: 2, mode, preserveAnimation });
const canary = 'HOST-PLAYBACK-123';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const width = 8;
const height = 5;
const colors = [[15, 128, 245], [225, 32, 107], [68, 236, 68]];
const poster = [120, 60, 240];
const pixelDigest = color => digest(Buffer.from(Array.from({ length: width * height }, () => color).flat()));
const proof = (plays, delays, still = null) => ({ width, height, plays,
  posterSha256: still ? pixelDigest(still) : null,
  frames: delays.map((delay, index) => ({ delay, pixelSha256: pixelDigest(colors[index]) })) });
const plans = [proof(4, [[17, 100], [91, 1000], [49, 200]], poster),
  proof(3, [[7, 100], [9, 100], [12, 100]]), proof(5, [[3, 50], [1, 8], [7, 40]]), proof(1, [[0, 100]]),
  null, proof(0, [[7, 100], [9, 100], [12, 100]])];
const names = ['file-0001.apng', 'file-0002.apng', 'file-0003.apng', 'file-0004.apng', 'file-0005.png', 'file-0006.apng'];
let revision;
let app;

function program(tool, args, options = {}) {
  const result = spawnSync(tool, args, { windowsHide: true, timeout: 30_000, ...options });
  assert.ifError(result.error);
  return result;
}
async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
}
async function portal(kind, label, x, y, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function wire(nodeId, portId, target, input) {
  const id = randomUUID();
  await apply({ kind: 'connect', id, source: { nodeId, portId }, target: { nodeId: target, portId: input } });
  return id;
}
async function graph(folder, label, config, policy, y) {
  const directory = await portal('directory', `${label} input`, 0, y, { folder: [folder] });
  const cleaner = await portal('metadata-cleaner', `${label} Cleaner`, 320, y, { config });
  const saver = await portal('saver', `${label} Saver`, 640, y, { config: { folder: label, ...policy } });
  const dataset = await portal('dataset', `${label} data`, 960, y);
  await wire(directory, 'files', cleaner, 'files');
  const link = await wire(cleaner, 'files', saver, 'files');
  await wire(cleaner, 'signal', saver, 'trigger');
  await wire(cleaner, 'data', dataset, 'data');
  return { cleaner, saver, dataset, link };
}
function publish(graph, folder) {
  return core.request({ kind: 'publishVerifiedExport', targetId: graph.saver, baseRevision: revision, operationId: randomUUID(),
    destination: path.join(project, folder) });
}
function u32(value) {
  const number = Buffer.alloc(4);
  number.writeUInt32BE(value);
  return number;
}
function chunk(kind, data) {
  const content = Buffer.concat([Buffer.from(kind), data]);
  return Buffer.concat([u32(data.length), content, u32(crc32(content))]);
}
function mutateControl(bytes, kind, mutation) {
  for (let offset = 8; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + size + 12;
    if (bytes.toString('ascii', offset + 4, offset + 8) === kind) {
      const data = Buffer.from(bytes.subarray(offset + 8, end - 4));
      mutation(data);
      return Buffer.concat([bytes.subarray(0, offset), chunk(kind, data), bytes.subarray(end)]);
    }
    offset = end;
  }
  throw new Error(`Missing ${kind}`);
}
function verify(bytes, plan) {
  const encoded = Buffer.from(JSON.stringify(plan));
  return program(executable, ['--verify-privacy-apng'], { input: Buffer.concat([u32(encoded.length), encoded, bytes]), encoding: 'utf8' });
}
async function checkOutputs(folder) {
  const output = path.join(project, folder, 'publication');
  assert.deepEqual(await readdir(output), names);
  const files = await Promise.all(names.map(name => readFile(path.join(output, name))));
  for (const [index, plan] of plans.entries()) {
    if (!plan) continue;
    const result = verify(files[index], plan);
    assert.equal(result.status, 0, `${names[index]} ${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).sha256, digest(files[index]));
    assert(!files[index].includes(canary));
  }
  const still = program(executable, ['--verify-privacy-png', `${width}`, `${height}`, pixelDigest(colors[0])], { input: files[4] });
  assert.equal(still.status, 0, still.stderr.toString());
  return files;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['sources', 'unsafe', 'Direct', 'manual', 'revoked', 'Bad']) await mkdir(path.join(project, folder));
  const python = process.env.FORGE_TEST_PDF_PYTHON ?? 'python';
  const fixtures = program(python, ['-c', `from pathlib import Path
from PIL import Image, PngImagePlugin
import sys
dest=Path(sys.argv[1])
canary=sys.argv[2]
size=(8,5)
colors=[(15,128,245),(225,32,107),(68,236,68)]
frames=[Image.new('RGB',size,color) for color in colors]
metadata=PngImagePlugin.PngInfo()
metadata.add_text('Author',canary)
Image.new('RGB',size,(120,60,240)).save(dest/'01-poster.apng',format='PNG',save_all=True,default_image=True,
  append_images=frames,duration=[17,91,245],loop=4,pnginfo=metadata)
frames[0].save(dest/'02-plays.gif',save_all=True,append_images=frames[1:],duration=[70,90,120],loop=2,comment=canary.encode())
frames[0].save(dest/'03-plays.webp',save_all=True,append_images=frames[1:],duration=[60,125,175],loop=5,lossless=True,xmp=canary.encode())
frames[0].save(dest/'04-once.gif')
frames[0].save(dest/'05-still.png',pnginfo=metadata)`, sources, canary], { encoding: 'utf8' });
  assert.equal(fixtures.status, 0, fixtures.stderr);
  const apngSource = path.join(sources, '01-poster.apng');
  const defaultDenominator = mutateControl(await readFile(apngSource), 'fcTL', data => {
    data.writeUInt16BE(17, 20);
    data.writeUInt16BE(0, 22);
  });
  const gifSource = Buffer.from(await readFile(path.join(sources, '02-plays.gif')));
  const loop = gifSource.indexOf('NETSCAPE2.0');
  assert(loop > 0 && gifSource[loop + 11] === 3 && gifSource[loop + 12] === 1);
  gifSource.writeUInt16LE(0, loop + 13);
  await Promise.all([writeFile(apngSource, defaultDenominator), writeFile(path.join(sources, '06-infinite.gif'), gifSource)]);
  const inputNames = await readdir(sources);
  const original = await Promise.all(inputNames.map(name => readFile(path.join(sources, name))));
  const inaccurate = Buffer.from(original[2]);
  const webpFrame = inaccurate.indexOf(Buffer.from('ANMF'));
  assert(webpFrame > 0);
  inaccurate.writeUIntLE(16_777_213, webpFrame + 20, 3);
  const interactive = Buffer.from(original[1]);
  const gifControl = interactive.indexOf(Buffer.from([0x21, 0xf9, 4]));
  assert(gifControl > 0);
  interactive[gifControl + 3] |= 2;
  await Promise.all([writeFile(path.join(unsafe, 'interactivity.gif'), interactive),
    writeFile(path.join(unsafe, 'unrepresentable-webp-delay.webp'), inaccurate),
    writeFile(path.join(unsafe, 'still.png'), original[4])]);

  const direct = await graph('sources', 'Direct', settings('uncompromising', true), raster, 0);
  const bad = await graph('unsafe', 'Bad', settings('safe', true), animation, 325);
  const initial = await request({ kind: 'runMetadataCleaner', targetId: direct.cleaner, operationId: randomUUID() });
  assert.deepEqual([initial.total, initial.cleaned, initial.failed], [6, 6, 0]);
  const policyDenied = await publish(direct, 'manual');
  assert.match(policyDenied.error?.message, /allows animated PNG/u);
  const linked = await request({ kind: 'linkedAssets', targetId: direct.saver, linkId: direct.link, offset: 0, limit: 10 });
  const ordinary = await core.request({ kind: 'exportLinkedWorkflowFile', targetId: direct.saver, linkId: direct.link,
    sourceRevision: linked.sourceRevision, versionId: linked.items[0].versionId, destination: path.join(run, 'must-not-release.apng') });
  assert.equal(ordinary.error?.code, 'RELEASE_GATE_REJECTED');
  await apply({ kind: 'editWorkflow', id: direct.saver, config: { folder: 'Direct', ...animation } });
  assert.equal((await publish(direct, 'manual')).value, 6);
  const directFiles = await checkOutputs('manual');
  const valid = directFiles[0];
  const mutations = [mutateControl(valid, 'acTL', data => data.writeUInt32BE(8, 4)),
    mutateControl(valid, 'fcTL', data => data.writeUInt16BE(12, 20)),
    mutateControl(valid, 'fcTL', data => data.writeUInt32BE(999, 0)),
    mutateControl(valid, 'fcTL', data => { data[25] = 1; }),
    Buffer.concat([valid.subarray(0, 33), chunk('tEXt', Buffer.from(canary)), valid.subarray(33)]),
    Buffer.concat([valid, Buffer.from(canary)])];
  for (const altered of mutations) assert.notEqual(verify(altered, plans[0]).status, 0);
  assert.notEqual(verify(valid, { ...plans[0], posterSha256: pixelDigest(colors[1]) }).status, 0);
  assert.notEqual(verify(valid, { ...plans[0], frames: plans[0].frames.slice().reverse() }).status, 0);
  await apply({ kind: 'editWorkflow', id: direct.cleaner, config: settings('uncompromising', false) });
  assert.equal((await publish(direct, 'revoked')).error?.code, 'RELEASE_GATE_REJECTED');
  await apply({ kind: 'editWorkflow', id: direct.saver, config: { folder: 'Direct', ...raster } });

  core.close();
  app = await _electron.launch({ executablePath: electron, args: [root], env: { ...process.env,
    FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const cleaner = page.locator(`.react-flow__node[data-id="${direct.cleaner}"]`);
  const choice = cleaner.getByRole('checkbox', { name: 'Preserve animation' });
  await choice.click();
  await expect(choice).toBeChecked();
  const saver = page.locator(`.react-flow__node[data-id="${direct.saver}"]`);
  await saver.getByLabel('Verified formats').selectOption('animations');
  await expect.poll(() => page.evaluate(async ([clean, save]) => {
    const { space } = (await window.forge.project.view()).value;
    const config = id => JSON.parse(space.nodes.find(node => node.id === id).content.payload).config;
    return [config(clean).preserveAnimation, config(save).policyId];
  }, [direct.cleaner, direct.saver])).toEqual([true, animation.policyId]);
  const runCleaner = nodeId => page.evaluate(async nodeId => {
    const api = window.forge.project;
    const projectId = (await api.view()).value.space.projectId;
    await api.runWorkflow({ projectId, nodeId });
    return (await api.metadataCleanerStatus({ projectId, targetId: nodeId })).value?.last;
  }, nodeId);
  assert.equal((await runCleaner(direct.cleaner))?.cleaned, 6);
  await expect.poll(() => readdir(path.join(project, 'Direct', 'publication')).catch(() => []), { timeout: 45_000 }).toEqual(names);
  assert.deepEqual((await checkOutputs('Direct')).map(digest), directFiles.map(digest));
  const incomplete = await runCleaner(bad.cleaner);
  assert.deepEqual([incomplete.cleaned, incomplete.failed], [1, 2]);
  assert.deepEqual(await readdir(path.join(project, 'Bad')), []);
  const data = await page.evaluate(async ([good, bad]) => {
    const api = window.forge.project;
    const projectId = (await api.view()).value.space.projectId;
    return Promise.all([good, bad].map(async nodeId => (await api.datasetWorkbook({ projectId, nodeId })).value));
  }, [direct.dataset, bad.dataset]);
  assert.match(JSON.stringify(data[0]), /Complete for the verified animation profile/u);
  assert.match(JSON.stringify(data[1]), /CLEAN_ANIMATION_TIMING_UNSUPPORTED/u);
  assert(!JSON.stringify(data).includes(canary));
  for (const [index, name] of inputNames.entries()) assert.deepEqual(await readFile(path.join(sources, name)), original[index]);
  console.log(JSON.stringify({ outcome: 'PASS', run, verifiedOutputFiles: names, exactFrameTiming: true, fullPlayCounts: [4, 3, 5, 1, 0],
    separatePoster: true, sameBytesAcrossRuns: true, workerMutationsRejected: 8,
    refusedOrdinarySaver: true, explicitPublicationPolicy: true, consentRevocation: true, blockedPartialSignal: true, originalBytesIntact: true }));
} finally {
  core.close();
  await app?.close();
}
