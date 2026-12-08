import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { zipSync, unzipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const executable = installation
  ? path.join(installation, 'slots', active.slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-fbx-'));
const title = 'Verified FBX qualification';
const project = path.join(run, title);
const core = new CoreClient(executable);
const canary = 'PRIVATE_FBX_GENERATOR';
const strictPolicy = { requireVerification: true, policyId: 'privacy.verified-artifacts.v1',
  policyDigest: '2a263b442f5d77f0541e755c6308774a54d764c650ec5b3dad8a65a479f841a9' };
const archivePolicy = { requireVerification: true, policyId: 'privacy.verified-archives.v1',
  policyDigest: 'a228dd16adbe58bf1a258c0df2f7b2baab485056b0c228fc3277ca0ecde8d8fd' };
let revision;

function word(value, width = 4) {
  const b = Buffer.alloc(width);
  if (width === 8) b.writeBigUInt64LE(BigInt(value));
  else b.writeUInt32LE(value);
  return b;
}
function text(value) {
  const b = Buffer.from(value);
  return Buffer.concat([Buffer.from('S'), word(b.length), b]);
}
function number(value, kind = 'I') {
  const b = Buffer.alloc(kind === 'I' ? 4 : 8);
  if (kind === 'I') b.writeInt32LE(value);
  else if (kind === 'L') b.writeBigInt64LE(BigInt(value));
  else b.writeDoubleLE(value);
  return Buffer.concat([Buffer.from(kind), b]);
}
function array(values, kind, compressed, extra = false) {
  const step = kind === 'i' ? 4 : 8;
  const raw = Buffer.alloc(step * values.length);
  values.forEach((value, index) => kind === 'i' ? raw.writeInt32LE(value, index * step) : raw.writeDoubleLE(value, index * step));
  const encoded = compressed ? deflateSync(raw) : raw;
  const bytes = extra ? Buffer.concat([encoded, Buffer.from([0])]) : encoded;
  return Buffer.concat([Buffer.from(kind), word(values.length), word(compressed ? 1 : 0), word(bytes.length), bytes]);
}
const entry = (name, values = [], children = []) => ({ name, values, children });
const field = (name, value) => entry(name, [typeof value === 'string' ? text(value) : number(value)]);
const property = (name, values, flag = '') => entry('P', [text(name), text('synthetic'), text(''), text(flag),
  ...values.map(value => typeof value === 'string' ? text(value) : number(value, 'D'))]);
const props = children => entry('Properties70', [], children);
function binary(version, entries) {
  const width = version < 7500 ? 4 : 8;
  const head = width * 3 + 1;
  const encode = (entry, start) => {
    const name = Buffer.from(entry.name);
    const values = Buffer.concat(entry.values);
    let offset = start + head + name.length + values.length;
    const children = entry.children.map(child => {
      const bytes = encode(child, offset);
      offset += bytes.length;
      return bytes;
    });
    const sentinel = Buffer.alloc(children.length ? head : 0);
    return Buffer.concat([word(offset + sentinel.length, width), word(entry.values.length, width), word(values.length, width),
      Buffer.from([name.length]), name, values, ...children, sentinel]);
  };
  const signature = Buffer.from('Kaydara FBX Binary  \0\x1a\0', 'binary');
  let offset = signature.length + 4;
  const encoded = entries.map(entry => {
    const bytes = encode(entry, offset);
    offset += bytes.length;
    return bytes;
  });
  const footer = Buffer.concat([Buffer.alloc(24), word(version), Buffer.alloc(120),
    Buffer.from('f85a8c6adef5d97eece90ce3758f290b', 'hex')]);
  return Buffer.concat([signature, word(version), ...encoded, Buffer.alloc(head), footer]);
}

function fixture({ version = 7400, compressed = false, secret = canary, bad = '' } = {}) {
  const settings = props([
    property('CoordAxis', [0]), property('CoordAxisSign', [1]), property('UpAxis', [1]), property('UpAxisSign', [1]),
    property('FrontAxis', [bad === 'axis' ? 1 : 2]), property('FrontAxisSign', [1]), property('UnitScaleFactor', [50]),
  ]);
  const mapped = (name, row, index, values) => entry(name, [number(0)], [
    field('Version', 101), field('Name', secret), field('MappingInformationType', 'ByPolygonVertex'),
    field('ReferenceInformationType', 'IndexToDirect'), entry(row, [array(values, 'd', compressed)]),
    entry(index, [array(row === 'Normals' ? [0, 0, 0, 0] : [0, 1, 2, 3], 'i', compressed)]),
  ]);
  const mesh = entry('Geometry', [number(10, 'L'), text(secret), text('Mesh')], [
    entry('Vertices', [array([0,0,0, 2,0,0, 2,2,0, 0,2,0], 'd', compressed, bad === 'compressed-tail')]),
    entry('PolygonVertexIndex', [array([0, 1, 2, bad === 'index' ? -10 : -4], 'i', compressed)]),
    mapped('LayerElementNormal', 'Normals', 'NormalsIndex', [0, 0, 2]),
    mapped('LayerElementUV', 'UV', 'UVIndex', [0,0, 1,0, 1,1, 0,1]),
    entry('Layer', [number(0)], ['LayerElementNormal', 'LayerElementUV'].map(name =>
      entry('LayerElement', [], [field('Type', name), field('TypedIndex', 0)]))),
  ]);
  const parent = entry('Model', [number(20, 'L'), text(secret), text('Null')], [
    props([property('Lcl Translation', [4,0,0]), property('Lcl Scaling', [2,2,2])]),
  ]);
  const model = entry('Model', [number(30, 'L'), text(secret), text('Mesh')], [
    field('Culling', 'CullingOff'), props([
      property('Lcl Translation', [0,2,0]), property('Lcl Rotation', [0,0,90]),
      property('InheritType', [1]), property('Custom information', [secret], 'U'),
      ...(bad === 'pivot' ? [property('RotationPivot', [1,0,0], 'U')] : []),
    ]),
  ]);
  const linkage = (a, b) => entry('C', [text('OO'), number(a, 'L'), number(b, 'L')]);
  return binary(version, [field('Creator', secret), entry('GlobalSettings', [], [settings]),
    ...(bad === 'document' ? [entry('Documents', [], [field('Count', 1), entry('Document',
      [number(123, 'L'), text(secret), text('Scene')], [field('RootNode', 20)])])] : []),
    entry('Objects', [], [mesh, parent, model, ...(bad === 'anim' ? [entry('AnimationStack')] : [])]),
    entry('Connections', [], [linkage(20, bad === 'cycle' ? 30 : 0), linkage(30, 20), linkage(10, 30)])]);
}

async function request(command) {
  const result = await core.request(command);
  assert(result.ok, JSON.stringify(result.error));
  return result.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
}
async function node(type, label, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x: 0, y: 0 }, content: {
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function wire(nodeId, portId, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: target, portId: input } });
}
async function graph(folder, output, mode, zip = false) {
  const directory = await node('directory', folder + ' input', { folder: [folder] });
  const cleaner = await node('metadata-cleaner', 'Cleaner ' + output, { config: { cleanerOptionsSchemaVersion: 2, mode, rebuildZipMembers: zip } });
  const saver = await node('saver', 'Saver ' + output, { config: { ...(zip ? archivePolicy : strictPolicy), folder: output } });
  await wire(directory, 'files', cleaner, 'files');
  await wire(cleaner, 'files', saver, 'files');
  await wire(cleaner, 'signal', saver, 'trigger');
  return { cleaner, saver, output };
}
const clean = targetId => request({ kind: 'runMetadataCleaner', targetId, operationId: randomUUID() });
const publish = ({ saver, output }) => core.request({ kind: 'publishVerifiedExport', targetId: saver,
  baseRevision: revision, operationId: randomUUID(), destination: path.join(project, output) });
const output = (folder, name) => readFile(path.join(project, folder, 'publication', name));

function readGlb(bytes) {
  const end = 20 + bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, end));
  const bin = bytes.subarray(end + 8);
  const field = id => {
    const a = json.accessors[id], v = json.bufferViews[a.bufferView];
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type];
    return Array.from({ length: a.count }, (_, row) => Array.from({ length: n }, (_, col) =>
      a.componentType === 5126 ? bin.readFloatLE(v.byteOffset + (row * n + col) * 4)
        : bin.readUInt32LE(v.byteOffset + (row * n + col) * 4)));
  };
  return { json, field };
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['media', 'partial', 'archive', 'safe', 'strict', 'blocked', 'released-zip']) {
    await mkdir(path.join(project, folder));
  }
  const first = fixture();
  const second = fixture({ version: 7500, compressed: true, secret: 'PRIVATE_ALTERNATE_NAMES' });
  await writeFile(path.join(project, 'media', '01-native.fbx'), first);
  await writeFile(path.join(project, 'media', '02-compressed.FBX'), second);
  for (const [index, version] of [7600, 7700].entries()) {
    await writeFile(path.join(project, 'media', `0${index + 3}-wide.fbx`), fixture({ version, compressed: true }));
  }
  const reference = process.env.FORGE_FBX_REFERENCE;
  if (reference) await writeFile(path.join(project, 'media', '05-blender.fbx'), await readFile(reference));
  const count = reference ? 5 : 4;
  for (const bad of ['axis', 'index', 'compressed-tail', 'pivot', 'anim', 'cycle', 'document']) {
    await writeFile(path.join(project, 'partial', bad + '.fbx'), fixture({ compressed: true, bad }));
  }
  await writeFile(path.join(project, 'partial', 'truncated.fbx'), first.subarray(0, -4));
  await writeFile(path.join(project, 'partial', 'ascii.fbx'), '; FBX 7.4.0 project file\nGlobalSettings: {}\nObjects: {}\n');
  await writeFile(path.join(project, 'partial', '00-valid.fbx'), first);
  const archive = Buffer.from(zipSync({ [canary + '.fbx']: second }));
  await writeFile(path.join(project, 'archive', 'source.zip'), archive);
  const safe = await graph('media', 'safe', 'safe');
  const strict = await graph('media', 'strict', 'uncompromising');
  const blocked = await graph('partial', 'blocked', 'safe');
  const compressed = await graph('archive', 'released-zip', 'uncompromising', true);
  const inspect = await node('metadata', 'Rebuilt FBX inspection');
  await wire(strict.cleaner, 'files', inspect, 'files');
  const preview = await request({ kind: 'metadataCleanerStatus', targetId: safe.cleaner });
  assert.equal(preview.plan.formats[0].output, 'GLB');
  for (const route of [safe, strict]) {
    const result = await clean(route.cleaner);
    assert.deepEqual([result.cleaned, result.failed], [count, 0], JSON.stringify(result));
    assert.equal((await publish(route)).value, count);
  }
  const failed = await clean(blocked.cleaner);
  assert.deepEqual([failed.cleaned, failed.failed], [1, 9], JSON.stringify(failed));
  assert.equal((await publish(blocked)).error?.code, 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'blocked')), []);
  assert.equal((await clean(compressed.cleaner)).cleaned, 1);
  assert.equal((await publish(compressed)).value, 1);
  const bytes = await output('safe', 'file-0001.glb');
  for (const folder of ['safe', 'strict']) for (const name of ['file-0001.glb', 'file-0002.glb', 'file-0003.glb', 'file-0004.glb']) {
    assert.deepEqual(await output(folder, name), bytes);
  }
  const variants = unzipSync(await output('released-zip', 'file-0001.zip'));
  assert.deepEqual(Object.keys(variants), ['file-0001.glb']);
  assert.deepEqual(Buffer.from(variants['file-0001.glb']), bytes);
  assert(!bytes.includes(canary) && !bytes.includes('PRIVATE_ALTERNATE_NAMES'));
  const { json, field: accessor } = readGlb(bytes);
  const [parent, model, basis] = json.nodes;
  assert.deepEqual(parent.translation, [4, 0, 0]);
  assert.deepEqual(parent.scale, [2, 2, 2]);
  assert.deepEqual(parent.children, [1]);
  assert.deepEqual(model.translation, [0, 2, 0]);
  assert(Math.abs(model.rotation[2] - Math.sqrt(0.5)) < 1e-6);
  assert.deepEqual(basis.matrix, [0.5,0,0,0, 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1]);
  assert.deepEqual(basis.children, [0]);
  assert.equal(json.materials[0].doubleSided, true);
  const [mesh] = json.meshes[0].primitives;
  assert.deepEqual(accessor(mesh.attributes.POSITION), [[0,0,0], [2,0,0], [2,2,0], [0,2,0]]);
  assert.deepEqual(accessor(mesh.attributes.NORMAL), Array.from({ length: 4 }, () => [0,0,1]));
  assert.deepEqual(accessor(mesh.attributes.TEXCOORD_0), [[0,1], [1,1], [1,0], [0,0]]);
  assert.deepEqual(accessor(mesh.indices).flat(), [0,1,2,0,2,3]);
  const inspection = await request({ kind: 'runMetadata', request: { targetId: inspect, baseRevision: revision, operationId: randomUUID() } });
  const inventory = await request({ kind: 'metadataFiles', targetId: inspect, resultId: inspection.id, offset: 0, limit: 10 });
  assert.equal(inventory.files.length, count);
  assert(inventory.files.every(({ asset }) => /^file-\d+\.glb$/u.test(asset.name)));
  const gltfValidator = process.env.FORGE_GLTF_VALIDATOR;
  if (gltfValidator) {
    const { validateBytes } = await import(pathToFileURL(gltfValidator).href);
    for (const name of await readdir(path.join(project, 'strict', 'publication'))) {
      const report = await validateBytes(Uint8Array.from(await output('strict', name)), { uri: name });
      assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues));
    }
  }
  assert.deepEqual(await readFile(path.join(project, 'media', '01-native.fbx')), first);
  assert.deepEqual(await readFile(path.join(project, 'archive', 'source.zip')), archive);
  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(installation), perMode: count,
    binaryVersions: [7400, 7500, 7600, 7700], blockedInputs: failed.failed, normalizedUnitsAndLocalTransforms: true,
    exactGeometryNormalsAndUv: true, verifiedArchiveChild: true, metadataNonInterference: true, inspectedRebuiltAssets: true,
    blenderReference: Boolean(reference), independentGltfValidator: Boolean(gltfValidator),
    sha256: createHash('sha256').update(bytes).digest('hex') }));
} finally {
  core.close();
}
