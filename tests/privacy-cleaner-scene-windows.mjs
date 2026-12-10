import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-cleaner-scene-'));
const title = 'Verified scene qualification';
const project = path.join(run, title);
const core = new CoreClient(executable);
const privateValue = 'PRIVATE_GLTF_OWNER_98721';
const digest = data => createHash('sha256').update(data).digest('hex');
const rasterPolicy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
const scenePolicy = { requireVerification: true, policyId: 'privacy.verified-artifacts.v1',
  policyDigest: '2a263b442f5d77f0541e755c6308774a54d764c650ec5b3dad8a65a479f841a9' };
let revision;
let app;

const u32 = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
const u32be = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes; };
const digestHeader = count => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64BE(BigInt(count)); return bytes; };
const uri = (type, bytes) => 'data:' + type + ';base64,' + bytes.toString('base64');
const json = value => Buffer.from(JSON.stringify(value));
const floatBytes = values => {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => bytes.writeFloatLE(value, index * 4));
  return bytes;
};
function chunk(kind, payload) {
  const bytes = Buffer.concat([Buffer.from(kind), payload]);
  return Buffer.concat([u32be(payload.length), bytes, u32be(crc32(bytes))]);
}
function glb(document, data) {
  const jsonBytes = json(document);
  const text = Buffer.concat([jsonBytes, Buffer.alloc((4 - jsonBytes.length % 4) % 4, 32)]);
  const bin = Buffer.concat([data, Buffer.alloc((4 - data.length % 4) % 4)]);
  return Buffer.concat([Buffer.from('glTF'), u32(2), u32(28 + text.length + bin.length),
    u32(text.length), Buffer.from('JSON'), text, u32(bin.length), Buffer.from('BIN\0'), bin]);
}

const rgb = Buffer.from([20, 80, 170, 140, 40, 50, 35, 70, 90, 250, 10, 240]);
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const comment = chunk('tEXt', Buffer.from('Comment\0' + privateValue));
const png = Buffer.concat([signature, chunk('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0])),
  comment, chunk('IDAT', deflateSync(Buffer.concat([Buffer.alloc(1), rgb.subarray(0, 6), Buffer.alloc(1), rgb.subarray(6)]))),
  chunk('IEND', Buffer.alloc(0))]);
const positions = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
const coords = [[0, 0], [1, 0], [0, 1]];
const indices = Buffer.from([0, 0, 1, 0, 2, 0]);
const vertexBuffer = Buffer.concat(positions.map((position, i) =>
  Buffer.concat([floatBytes([...position, ...coords[i]]), Buffer.from('PRIV')])));
const bin = Buffer.concat([vertexBuffer, indices, Buffer.from('SECRET'), png, Buffer.from(privateValue)]);
const scene = {
  asset: { version: '2.0', generator: privateValue, copyright: privateValue },
  scene: 0, scenes: [{ nodes: [0], name: privateValue }],
  nodes: [{ mesh: 0, translation: [0, 2, 0], name: privateValue }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
  materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 }, extras: { owner: privateValue } }],
  textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 9729 }],
  images: [{ bufferView: 2, mimeType: 'image/png', name: privateValue }],
  buffers: [{ byteLength: bin.length }],
  bufferViews: [{ buffer: 0, byteLength: 72, byteStride: 24, target: 34962 },
    { buffer: 0, byteOffset: 72, byteLength: 6, target: 34963 },
    { buffer: 0, byteOffset: 84, byteLength: png.length }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
    { bufferView: 0, byteOffset: 12, componentType: 5126, count: 3, type: 'VEC2' },
    { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' }],
  extensionsUsed: ['KHR_xmp_json_ld'], extensions: { KHR_xmp_json_ld: { packets: [{ title: privateValue }] } },
};
const embedded = structuredClone(scene);
embedded.buffers[0].uri = uri('application/octet-stream', bin);
embedded.images[0] = { uri: uri('image/png', png) };
const originalBinary = glb(scene, bin);
const originalText = json(embedded);

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function portal(type, label, x, y, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function wire(nodeId, portId, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: target, portId: input } });
}
async function graph(folder, label, y, policy) {
  const directory = await portal('directory', label + ' inputs', -360, y, { folder: [folder] });
  const cleaner = await portal('metadata-cleaner', label + ' Cleaner', 0, y,
    { config: { cleanerOptionsSchemaVersion: 2, mode: 'uncompromising' } });
  const saver = await portal('saver', label + ' Saver', 370, y, { config: { ...policy, folder: 'released-' + label } });
  const signal = await portal('signal-button', label + ' Signal', -360, y - 105);
  await wire(directory, 'files', cleaner, 'files');
  await wire(signal, 'signal', cleaner, 'trigger');
  await wire(cleaner, 'files', saver, 'files');
  await wire(cleaner, 'signal', saver, 'trigger');
  return { cleaner, saver };
}
function worker(bytes, plan) {
  const both = Buffer.concat([u32be(plan.length), plan, bytes]);
  const result = spawnSync(executable, ['--verify-privacy-glb'], {
    input: both, windowsHide: true, timeout: 20_000, encoding: 'utf8',
  });
  assert.ifError(result.error);
  return result;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['good', 'limited', 'direct', 'released-Good', 'released-Limited']) await mkdir(path.join(project, folder));
  await writeFile(path.join(project, 'good', '01-private.glb'), originalBinary);
  await writeFile(path.join(project, 'good', '02-embedded.gltf'), originalText);
  await writeFile(path.join(project, 'good', '03-private.png'), png);
  const remote = structuredClone(embedded);
  remote.images[0].uri = 'https://example.invalid/private.png';
  const overlapping = structuredClone(scene);
  overlapping.images[0].bufferView = 0;
  const extension = structuredClone(embedded);
  extension.extensionsRequired = ['KHR_draco_mesh_compression'];
  const invalidIndex = Buffer.from(bin);
  invalidIndex.writeUInt16LE(9, 72);
  const cycle = structuredClone(embedded);
  cycle.nodes[0].children = [0];
  const negatives = { '01-remote.gltf': json(remote), '02-overlap.glb': glb(overlapping, bin),
    '03-extension.gltf': json(extension), '04-index.glb': glb(scene, invalidIndex), '05-cycle.gltf': json(cycle) };
  for (const [name, bytes] of Object.entries(negatives)) await writeFile(path.join(project, 'limited', name), bytes);
  await writeFile(path.join(project, 'limited', '00-approved.glb'), originalBinary);
  const good = await graph('good', 'Good', 0, rasterPolicy);
  const limited = await graph('limited', 'Limited', 300, scenePolicy);
  const validRun = await request({ kind: 'runMetadataCleaner', targetId: good.cleaner, operationId: randomUUID() });
  assert.equal(validRun.cleaned, 3);
  async function attempt(saver) {
    return core.request({ kind: 'publishVerifiedExport', targetId: saver, baseRevision: revision, operationId: randomUUID(),
      destination: path.join(project, 'direct') });
  }
  const wrongPolicy = await attempt(good.saver);
  assert.equal(wrongPolicy.error?.code, 'RELEASE_GATE_REJECTED');
  assert.match(wrongPolicy.error.message, /allows 3D scenes/);
  const limitedRun = await request({ kind: 'runMetadataCleaner', targetId: limited.cleaner, operationId: randomUUID() });
  assert.equal(limitedRun.cleaned, 1);
  assert.equal(limitedRun.failed, 5);
  assert.equal((await attempt(limited.saver)).error?.code, 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'direct')), []);
  await apply({ kind: 'editWorkflow', id: good.saver, config: { ...scenePolicy, folder: 'released-Good' } });
  const strictPublished = await attempt(good.saver);
  assert(strictPublished.ok, JSON.stringify(strictPublished.error));
  assert.equal(strictPublished.value, 3);
  await apply({ kind: 'editWorkflow', id: good.saver, config: { ...rasterPolicy, folder: 'released-Good' } });
  await apply({ kind: 'editWorkflow', id: good.cleaner, config: { cleanerOptionsSchemaVersion: 2, mode: 'safe' } });
  core.close();
  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const saver = page.locator(`.react-flow__node[data-id="${good.saver}"]`);
  await saver.getByLabel('Verified formats').selectOption('artifacts');
  await expect.poll(() => page.evaluate(async id => {
    const reply = await window.forge.project.view();
    return JSON.parse(reply.value.space.nodes.find(node => node.id === id).content.payload).config.policyId;
  }, good.saver)).toBe(scenePolicy.policyId);
  await page.getByRole('article', { name: 'Good Signal', exact: true }).getByRole('button', { name: 'Send signal' }).click();
  const publication = path.join(project, 'released-Good', 'publication');
  const names = ['file-0001.glb', 'file-0002.glb', 'file-0003.png'];
  await expect.poll(() => readdir(publication).catch(() => []), { timeout: 45_000 }).toEqual(names);
  const output = await readFile(path.join(publication, names[0]));
  assert.deepEqual(output, await readFile(path.join(publication, names[1])));
  for (const name of names) {
    assert.deepEqual(await readFile(path.join(publication, name)), await readFile(path.join(project, 'direct', 'publication', name)));
  }
  assert(!output.includes(privateValue) && !output.includes('PRIV') && !output.includes('SECRET') && !output.includes('tEXt'));
  const jsonEnd = 20 + output.readUInt32LE(12);
  const graphJson = Buffer.from(output.toString('utf8', 20, jsonEnd).trimEnd());
  const publishedScene = JSON.parse(graphJson);
  assert.equal(publishedScene.images[0].mimeType, 'image/png');
  assert.deepEqual(publishedScene.nodes[0].translation, [0, 2, 0]);
  assert.equal(publishedScene.materials[0].pbrMetallicRoughness.baseColorTexture.index, 0);
  assert.equal(publishedScene.textures[0].sampler, 0);
  const approved = json({
    jsonSha256: digest(graphJson),
    geometrySha256: digest(Buffer.concat([
      digestHeader(3), floatBytes(positions.flat()), digestHeader(3), floatBytes(coords.flat()), digestHeader(3), indices,
    ])),
    textures: [{ width: 2, height: 2, pixelSha256: digest(rgb) }],
  });
  const proof = worker(output, approved);
  assert.equal(proof.status, 0, proof.stderr);
  assert.equal(JSON.parse(proof.stdout).sha256, digest(output));
  for (const offset of [jsonEnd + 8 + 66, jsonEnd + 8 + 12, output.indexOf(Buffer.from('IDAT')) + 5]) {
    const corrupt = Buffer.from(output);
    corrupt[offset] ^= 1;
    assert.notEqual(worker(corrupt, approved).status, 0);
  }
  const extra = Buffer.concat([output, u32(4), Buffer.from('PRIV'), Buffer.alloc(4)]);
  extra.writeUInt32LE(extra.length, 8);
  assert.notEqual(worker(extra, approved).status, 0);
  await page.getByRole('article', { name: 'Limited Signal', exact: true }).getByRole('button', { name: 'Send signal' }).click();
  await expect(page.getByRole('article', { name: 'Limited Cleaner', exact: true }).getByRole('alert'))
    .toContainText('1 of 6 files cleaned');
  await assert.rejects(readdir(path.join(project, 'released-Limited', 'publication')), { code: 'ENOENT' });
  assert.deepEqual(await readFile(path.join(project, 'good', '01-private.glb')), originalBinary);
  assert.deepEqual(await readFile(path.join(project, 'good', '02-embedded.gltf')), originalText);
  assert.deepEqual(await readFile(path.join(project, 'good', '03-private.png')), png);
  console.log(JSON.stringify({ outcome: 'PASS', run, published: 6, embeddedBinAndInlineImages: true,
    originalBytesIntact: true, unchangedSceneGeometryAndTexturePixels: true, blockedInputs: 5,
    exercisedModes: ['safe', 'uncompromising'], oldPolicyRejectedScene: true, independentVerifierRejectedMutations: 4,
    mixedRasterAndSceneBatch: true, partialBlockedSignal: true }));
} finally {
  core.close();
  await app?.close();
}
