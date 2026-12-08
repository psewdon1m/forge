import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const executable = installation
  ? path.join(installation, 'slots', active.slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-obj-'));
const title = 'Verified OBJ qualification';
const project = path.join(run, title);
const core = new CoreClient(executable);
const canary = 'PRIVATE_OBJ_OWNER';
const scenePolicy = { requireVerification: true, policyId: 'privacy.verified-artifacts.v1',
  policyDigest: '2a263b442f5d77f0541e755c6308774a54d764c650ec5b3dad8a65a479f841a9' };
const archivePolicy = { requireVerification: true, policyId: 'privacy.verified-archives.v1',
  policyDigest: 'a228dd16adbe58bf1a258c0df2f7b2baab485056b0c228fc3277ca0ecde8d8fd' };
const rasterPolicy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
const hash = value => createHash('sha256').update(value).digest('hex');
let revision;

const vertices = 'v 0 0 0\nv 2 0 0\nv 2 2 0\nv 0 2 0\n';
const uv = 'vt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\n';
const quad = `# ${canary}\no ${canary} object\n${vertices}${uv}vn 0 0 2\ns 17\nf 1/1/1 2/2/1 3/3/1 4/4/1 # ${canary}\nv 999 999 999\n`;
const relative = `\uFEFF# unrelated history\no another object\n${vertices}${uv}vn 0 0 1\ns on\nf -4/-4/-1 -3/-3/-1 -2/-2/-1 -1/-1/-1\n`.replaceAll('\n', '\r\n');
const concave = 'v 0 0 0\nv 2 0 0\nv 2 1 0\nv 1 1 0\nv 1 2 0\nv 0 2 0\nf 1 2 3 4 5 6\ng reverse\nf 6 5 4 3 2 1\n';
const seam = `${vertices}${uv}vt 0.25 0.5\nvn 0 0 1\nvn 0 1 0\nf 1/1/1 2/2/1 3/3/1\nf 1/5/2 3/3/2 4/4/2\n`;
const plain = `${vertices}f 1 2 3\n`;
const rejected = {
  external: `${plain}mtllib ${canary}.mtl\n`,
  unboundMaterial: `${vertices}usemtl candidate\nf 1 2 3\n`,
  linked: `${plain}call external.obj\n`,
  commandDirective: `${plain}csh disabled-in-verified-profile\n`,
  freeform: `${plain}cstype bezier\n`,
  lineElement: `${plain}l 1 2 3\n`,
  missingRef: `${vertices}f 1 2 9\n`,
  relativeUnderflow: `${vertices}f -5 -3 -2\n`,
  zeroRef: `${vertices}f 0 2 3\n`,
  explicitNormalMissing: `${vertices}s 3\nf 1 2 3\n`,
  channelsMixed: `${vertices}${uv}f 1/1 2 3/3\n`,
  selfIntersection: `${vertices}f 1 3 2 4\n`,
  unequalCrossing: 'v 0 0 0\nv 3 2 0\nv 0 3 0\nv 2 0 0\nf 1 2 3 4\n',
  bentFace: `${vertices}v 0 2 1\nf 1 2 3 5\n`,
  degenerate: `${vertices}f 1 2 2\n`,
  nonFinite: `${plain}v 0 0 inf\n`,
  embeddedNull: `${plain}# embedded null\0\n`,
  continuation: `${vertices}g continued \\ \nf 1 2 3\n`,
};
const limited = `${vertices}f ${Array(33).fill(1).join(' ')}\n`;
const originals = { '01-absolute.obj': quad, '02-relative.obj': relative, '03-concave.obj': concave, '04-seam.obj': seam };

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
}
async function node(type, label, settings = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x: 0, y: 0 }, content: {
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(settings),
  } } });
  return id;
}
async function wire(nodeId, portId, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: target, portId: input } });
}
async function graph(source, output, mode, policy, rebuildZipMembers = false) {
  const cleaner = await node('metadata-cleaner', 'Cleaner ' + output,
    { config: { cleanerOptionsSchemaVersion: 2, mode, rebuildZipMembers } });
  const saver = await node('saver', 'Saver ' + output, { config: { ...policy, folder: output } });
  await wire(source, 'files', cleaner, 'files');
  await wire(cleaner, 'files', saver, 'files');
  await wire(cleaner, 'signal', saver, 'trigger');
  return { cleaner, saver, output };
}
const clean = cleaner => request({ kind: 'runMetadataCleaner', targetId: cleaner, operationId: randomUUID() });
const publish = ({ saver, output }) => core.request({ kind: 'publishVerifiedExport', targetId: saver, baseRevision: revision,
  operationId: randomUUID(), destination: path.join(project, output) });
const published = (folder, name) => readFile(path.join(project, folder, 'publication', name));

function readGlb(bytes) {
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  const json = bytes.subarray(20, jsonEnd);
  const scene = JSON.parse(json);
  const bin = bytes.subarray(jsonEnd + 8);
  assert.equal(bin.length, bytes.readUInt32LE(jsonEnd));
  assert(!scene.images && !scene.textures && !scene.animations && !scene.extensions);
  assert.equal(scene.buffers[0].uri, undefined);
  const components = { SCALAR: 1, VEC2: 2, VEC3: 3 };
  const access = id => {
    const accessor = scene.accessors[id];
    const view = scene.bufferViews[accessor.bufferView];
    const size = components[accessor.type];
    const start = view.byteOffset + (accessor.byteOffset ?? 0);
    assert.equal(view.byteLength, accessor.count * size * 4);
    return Array.from({ length: accessor.count }, (_, i) =>
      Array.from({ length: size }, (_, j) => accessor.componentType === 5126
        ? bin.readFloatLE(start + (i * size + j) * 4)
        : bin.readUInt32LE(start + (i * size + j) * 4)));
  };
  return { scene, access, bin, json, jsonEnd };
}

function checkPolygon(geometry, mesh, expected) {
  const [primitive] = geometry.scene.meshes[mesh].primitives;
  const positions = geometry.access(primitive.attributes.POSITION);
  const indices = geometry.access(primitive.indices).flat();
  assert.equal(indices.length, 12);
  let area = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [[x, y], [a, b], [c, d]] = indices.slice(i, i + 3).map(index => positions[index]);
    const triangle = ((a - x) * (d - y) - (c - x) * (b - y)) / 2;
    assert.equal(Math.sign(triangle), Math.sign(expected));
    assert(x + a + c <= 3 || y + b + d <= 3);
    area += triangle;
  }
  assert.equal(area, expected);
}

function verify(bytes, approved) {
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(approved.length);
  const result = spawnSync(nativeToolPath(executable), ['--verify-privacy-glb'], {
    input: Buffer.concat([prefix, approved, bytes]), encoding: 'utf8', windowsHide: true, timeout: 20_000,
  });
  assert.ifError(result.error);
  return result;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const name of ['input', 'mixed', 'nested', 'nested-linked', 'safe', 'strict', 'blocked', 'archived', 'partial-archive']) {
    await mkdir(path.join(project, name));
  }
  for (const [name, data] of Object.entries(originals)) await writeFile(path.join(project, 'input', name), data);
  await writeFile(path.join(project, 'mixed', '00-good.obj'), plain);
  for (const [name, data] of Object.entries({ ...rejected, limited })) {
    await writeFile(path.join(project, 'mixed', name + '.obj'), data);
  }
  const archive = zipSync({ [`${canary}.zip`]: zipSync({ [`${canary}.obj`]: Buffer.from(quad) }) });
  await writeFile(path.join(project, 'nested', 'private.zip'), archive);
  const withMaterial = zipSync({
    '01-standalone.obj': Buffer.from(quad),
    '02-linked.obj': Buffer.from(`${vertices}mtllib sibling.mtl\nusemtl neutral\nf 1 2 3\n`),
    'sibling.mtl': Buffer.from('newmtl neutral\nKd 1 1 1\n'),
  });
  await writeFile(path.join(project, 'nested-linked', 'with-material.zip'), withMaterial);
  const input = await node('directory', 'OBJ input', { folder: ['input'] });
  const mixed = await node('directory', 'Mixed input', { folder: ['mixed'] });
  const nested = await node('directory', 'ZIP input', { folder: ['nested'] });
  const linkedArchive = await node('directory', 'ZIP with material input', { folder: ['nested-linked'] });
  const safe = await graph(input, 'safe', 'safe', scenePolicy);
  const strict = await graph(input, 'strict', 'uncompromising', rasterPolicy);
  const blocked = await graph(mixed, 'blocked', 'safe', scenePolicy);
  const archived = await graph(nested, 'archived', 'uncompromising', archivePolicy, true);
  const partial = await graph(linkedArchive, 'partial-archive', 'safe', archivePolicy, true);
  const inspect = await node('metadata', 'Clean GLB inspection');
  const dataset = await node('dataset', 'OBJ cleaning report');
  const blockedReport = await node('dataset', 'Blocked OBJ report');
  await wire(strict.cleaner, 'files', inspect, 'files');
  await wire(strict.cleaner, 'data', dataset, 'data');
  await wire(blocked.cleaner, 'data', blockedReport, 'data');
  const preflight = await request({ kind: 'metadataCleanerStatus', targetId: strict.cleaner });
  assert(preflight.plan.formats[0]?.warning?.includes('External materials'), JSON.stringify(preflight.plan.formats));
  assert.equal(preflight.plan.formats[0].output, 'GLB');

  for (const target of [safe, strict]) {
    const result = await clean(target.cleaner);
    assert.deepEqual([result.cleaned, result.failed], [4, 0], JSON.stringify(result));
  }
  assert.match((await publish(strict)).error?.message, /allows 3D scenes/);
  await apply({ kind: 'editWorkflow', id: strict.saver, config: { ...scenePolicy, folder: 'strict' } });
  assert.equal((await publish(safe)).value, 4);
  assert.equal((await publish(strict)).value, 4);
  const failed = await clean(blocked.cleaner);
  assert.deepEqual([failed.cleaned, failed.failed], [1, Object.keys(rejected).length + 1]);
  assert.equal((await publish(blocked)).error?.code, 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'blocked')), []);
  const report = JSON.stringify(await request({ kind: 'datasetWorkbook', nodeId: dataset }));
  assert(report.includes('unreferenced geometry data were excluded') && !report.includes(canary));
  const denial = JSON.stringify(await request({ kind: 'datasetWorkbook', nodeId: blockedReport }));
  assert(denial.includes('Unsupported') && denial.includes('Limit') && !denial.includes(canary), denial.slice(0, 2800));
  assert.equal((await clean(archived.cleaner)).cleaned, 1);
  assert.equal((await publish(archived)).value, 1);
  assert.equal((await clean(partial.cleaner)).partial, 1);
  assert.equal((await publish(partial)).error?.code, 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'partial-archive')), []);

  const names = await readdir(path.join(project, 'safe', 'publication'));
  assert.deepEqual(names, Array.from({ length: 4 }, (_, i) => `file-000${i + 1}.glb`));
  const outputs = await Promise.all(names.map(name => published('safe', name)));
  for (const [index, name] of names.entries()) {
    assert.deepEqual(outputs[index], await published('strict', name));
    assert(!outputs[index].includes(canary));
  }
  assert.deepEqual(outputs[0], outputs[1]);
  const containers = unzipSync(await published('archived', 'file-0001.zip'));
  assert.deepEqual(Object.keys(containers), ['file-0001.zip']);
  const children = unzipSync(containers['file-0001.zip']);
  assert.deepEqual(Object.keys(children), ['file-0001.glb']);
  assert.deepEqual(Buffer.from(children['file-0001.glb']), outputs[0]);

  const quadOutput = readGlb(outputs[0]);
  const [quadPrimitive] = quadOutput.scene.meshes[0].primitives;
  const { POSITION, NORMAL, TEXCOORD_0: TEXCOORD } = quadPrimitive.attributes;
  assert.deepEqual(quadOutput.access(POSITION), [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]]);
  assert.deepEqual(quadOutput.access(TEXCOORD), [[0, 1], [1, 1], [1, 0], [0, 0]]);
  assert.deepEqual(quadOutput.access(NORMAL), Array.from({ length: 4 }, () => [0, 0, 1]));
  assert.deepEqual(quadOutput.access(quadPrimitive.indices).flat(), [0, 1, 2, 0, 2, 3]);
  const concaveOutput = readGlb(outputs[2]);
  assert.equal(concaveOutput.scene.meshes.length, 2);
  checkPolygon(concaveOutput, 0, 3);
  checkPolygon(concaveOutput, 1, -3);
  const seamOutput = readGlb(outputs[3]);
  assert.equal(seamOutput.scene.accessors[0].count, 6);
  const [seamPrimitive] = seamOutput.scene.meshes[0].primitives;
  assert.deepEqual(seamOutput.access(seamPrimitive.attributes.TEXCOORD_0)[3], [0.25, 0.5]);
  assert.deepEqual(seamOutput.access(seamPrimitive.attributes.NORMAL)[3], [0, 1, 0]);

  const inspection = await request({ kind: 'runMetadata', request: { targetId: inspect, baseRevision: revision, operationId: randomUUID() } });
  const observed = await request({ kind: 'metadataFiles', targetId: inspect, resultId: inspection.id, offset: 0, limit: 8 });
  assert.deepEqual(observed.files.map(item => item.asset.name).sort(), names);
  const sourceEvidence = await request({ kind: 'metadataDeep', targetId: inspect, resultId: inspection.id, versionId: observed.files[0].asset.versionId });
  assert.equal(sourceEvidence.structure.version, 1);
  const expected = createHash('sha256');
  for (const accessor of quadOutput.scene.accessors) {
    const view = quadOutput.scene.bufferViews[accessor.bufferView];
    const count = Buffer.alloc(8);
    count.writeBigUInt64BE(BigInt(accessor.count));
    expected.update(count).update(quadOutput.bin.subarray(view.byteOffset, view.byteOffset + view.byteLength));
  }
  const approved = Buffer.from(JSON.stringify({ jsonSha256: hash(Buffer.from(quadOutput.json.toString().trimEnd())),
    geometrySha256: expected.digest('hex'), textures: [] }));
  const proof = verify(outputs[0], approved);
  assert.equal(proof.status, 0, proof.stderr);
  assert.equal(JSON.parse(proof.stdout).sha256, hash(outputs[0]));
  for (const id of [POSITION, NORMAL, TEXCOORD, quadPrimitive.indices]) {
    const view = quadOutput.scene.bufferViews[id];
    const mutation = Buffer.from(outputs[0]);
    mutation[quadOutput.jsonEnd + 8 + view.byteOffset] ^= 1;
    assert.notEqual(verify(mutation, approved).status, 0);
  }
  for (const [name, source] of Object.entries(originals)) {
    assert.deepEqual(await readFile(path.join(project, 'input', name)), Buffer.from(source));
  }
  assert.deepEqual(await readFile(path.join(project, 'nested', 'private.zip')), Buffer.from(archive));
  assert.deepEqual(await readFile(path.join(project, 'nested-linked', 'with-material.zip')), Buffer.from(withMaterial));
  const validator = process.env.FORGE_GLTF_VALIDATOR;
  if (validator) {
    const { validateBytes } = await import(pathToFileURL(validator).href);
    for (const [index, output] of outputs.entries()) {
      const report = await validateBytes(Uint8Array.from(output), { uri: names[index] });
      assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues));
    }
  }
  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(installation), verifiedObjectsPerMode: outputs.length,
    independentGltfValidator: Boolean(validator), separateIndicesAndSeams: true, convexAndConcaveWinding: true,
    neutralNestedZipMember: true, archivedMaterialDependencyBlocked: true, verifiedInspectionSource: true,
    geometryMutationsRejected: 4, blockedInputs: failed.failed }));
} finally {
  core.close();
}
