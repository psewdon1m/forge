import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const bin = installation && path.join(installation, 'slots', active.slot, 'resources', 'bin');
const executable = bin ? path.join(bin, 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
const python = bin ? path.join(bin, 'metadata-tools', 'file-intelligence', 'openusd', 'python.exe')
  : process.env.FORGE_METADATA_USD_PYTHON;
assert(executable && python);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-usd-'));
const title = 'Verified USD qualification';
const project = path.join(run, title);
const core = new CoreClient(executable);
const canary = 'PRIVATE_USD_PROVENANCE';
const strictPolicy = { requireVerification: true, policyId: 'privacy.verified-artifacts.v1',
  policyDigest: '2a263b442f5d77f0541e755c6308774a54d764c650ec5b3dad8a65a479f841a9' };
const archivePolicy = { requireVerification: true, policyId: 'privacy.verified-archives.v1',
  policyDigest: 'a228dd16adbe58bf1a258c0df2f7b2baab485056b0c228fc3277ca0ecde8d8fd' };
let revision;

function layer(secret = canary) {
  return `#usda 1.0
(
    defaultPrim = "Root_${secret}"
    doc = "${secret}"
    metersPerUnit = 1
    upAxis = "Z"
)
def Xform "Root_${secret}" (
    customData = { string author = "${secret}" }
)
{
    custom string userProperties:blender:object_name = "${secret}"
    double3 xformOp:translate = (2, -3, 1)
    uniform token[] xformOpOrder = ["xformOp:translate"]
    def Mesh "Mesh_${secret}"
    {
        uniform token subdivisionScheme = "none"
        uniform token orientation = "rightHanded"
        uniform bool doubleSided = true
        int[] faceVertexCounts = [5]
        int[] faceVertexIndices = [0, 1, 2, 3, 4]
        point3f[] points = [(0, 0, 0), (2, 0, 0), (1.25, 0.5, 0), (2, 2, 0), (0, 2, 0)]
        normal3f[] normals = [(0, 0, 1)] (interpolation = "constant")
        texCoord2f[] primvars:st = [(0, 1), (1, 1), (0.625, 0.25), (1, 0), (0, 0)] (interpolation = "faceVarying")
        int[] primvars:st:indices = [4, 3, 2, 1, 0]
    }
}
`;
}

function authorPackages() {
  const script = `
from pxr import Sdf

layer = Sdf.Layer.FindOrOpen('media/01-layer.usda')
assert layer.Export('media/03-crate.usdc')

def package(path, second=False):
    writer = Sdf.ZipFileWriter.CreateNew(path)
    assert writer.AddFile('media/03-crate.usdc', 'PRIVATE_USD_PROVENANCE.usdc')
    if second:
        assert writer.AddFile('media/01-layer.usda', 'unused.usda')
    assert writer.Save()

package('media/04-package.usdz')
package('invalid/multiple.usdz', True)
`;
  const program = process.platform === 'win32' && python.length >= 248 ? path.toNamespacedPath(python) : python;
  execFileSync(program, ['-I', '-c', script], { cwd: project, timeout: 20_000, stdio: 'pipe' });
}

async function request(message) {
  const result = await core.request(message);
  assert(!result.error, JSON.stringify({ message, result }));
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
  const directory = await node('directory', folder, { folder: [folder] });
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
    const count = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type];
    return Array.from({ length: a.count }, (_, row) => Array.from({ length: count }, (_, col) =>
      a.componentType === 5126 ? bin.readFloatLE(v.byteOffset + (row * count + col) * 4)
        : bin.readUInt32LE(v.byteOffset + (row * count + col) * 4)));
  };
  return { json, field };
}

function verifyMesh(bytes, expectedSign, basis, reset = false) {
  const { json, field } = readGlb(bytes);
  assert.deepEqual(json.nodes[0].matrix.slice(12), [2, -3, 1, 1]);
  assert.deepEqual(json.nodes[0].children, reset ? undefined : [1]);
  assert.deepEqual(json.nodes[2].matrix, basis);
  assert.deepEqual(json.nodes[2].children, reset ? [0, 1] : [0]);
  const mesh = json.meshes[0].primitives[0];
  assert.equal(json.materials[mesh.material].doubleSided, true);
  const points = field(mesh.attributes.POSITION);
  assert.deepEqual(points, [[0, 0, 0], [2, 0, 0], [1.25, 0.5, 0], [2, 2, 0], [0, 2, 0]]);
  assert.deepEqual(field(mesh.attributes.NORMAL), Array.from({ length: 5 }, () => [0, 0, expectedSign]));
  assert.deepEqual(field(mesh.attributes.TEXCOORD_0), [[0, 1], [1, 1], [0.625, 0.75], [1, 0], [0, 0]]);
  const faces = field(mesh.indices).flat();
  assert.equal(faces.length, 9);
  const signedAreas = [];
  for (let i = 0; i < faces.length; i += 3) {
    const [a, b, c] = faces.slice(i, i + 3).map(index => points[index]);
    signedAreas.push(((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2);
  }
  assert(signedAreas.every(area => Math.sign(area) === expectedSign));
  assert.equal(signedAreas.reduce((total, area) => total + area, 0), 3.25 * expectedSign);
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['media', 'invalid', 'archive', 'safe', 'strict', 'blocked', 'released-zip']) {
    await mkdir(path.join(project, folder));
  }
  const first = Buffer.from(layer());
  await writeFile(path.join(project, 'media', '01-layer.usda'), first);
  await writeFile(path.join(project, 'media', '02-renamed.usd'), layer('PRIVATE_RENAMED_SOURCE'));
  authorPackages();
  const packageBytes = await readFile(path.join(project, 'media', '04-package.usdz'));
  await writeFile(path.join(project, 'media', '05-left.usda'), layer().replace('rightHanded', 'leftHanded')
    .replace('normals = [(0, 0, 1)]', 'normals = [(0, 0, -1)]'));
  const reset = layer().replace('upAxis = "Z"', 'upAxis = "Y"').replace('metersPerUnit = 1', 'metersPerUnit = 0.5').replace('point3f[] points',
    'uniform token[] xformOpOrder = ["!resetXformStack!"]\n        point3f[] points');
  await writeFile(path.join(project, 'media', '06-reset.usda'), reset);
  const reference = process.env.FORGE_USD_REFERENCE;
  if (reference) await writeFile(path.join(project, 'media', '07-blender.usda'), await readFile(reference));
  const count = reference ? 7 : 6;

  const rejectedLayers = {
    sublayer: layer().replace('metersPerUnit = 1', 'subLayers = [@./unopened.usda@]\n    metersPerUnit = 1'),
    reference: layer().replace('customData =', 'prepend references = @./unopened.usda@\n    customData ='),
    invisible: layer().replace('uniform token orientation', 'token visibility = "invisible"\n        uniform token orientation'),
    animation: layer().replace('double3 xformOp:translate =', 'double3 xformOp:translate.timeSamples = {0: (0, 0, 0)}\n    double3 xformOp:translate ='),
    subdivision: layer().replace('subdivisionScheme = "none"', 'subdivisionScheme = "catmullClark"'),
    mirrored: layer().replace('uniform token[] xformOpOrder = ["xformOp:translate"]',
      'float3 xformOp:scale = (-1, 1, 1)\n    uniform token[] xformOpOrder = ["xformOp:scale", "xformOp:translate"]'),
    topology: layer().replace('Indices = [0, 1, 2, 3, 4]', 'Indices = [0, 1, 2, 3, 99]'),
    order: layer().replace('xformOpOrder = ["xformOp:translate"]', 'xformOpOrder = ["xformOp:translate", "xformOp:scale"]'),
    uv: layer().replace('indices = [4, 3, 2, 1, 0]', 'indices = [4, 3, 2, 1, 999]'),
  };
  for (const [name, contents] of Object.entries(rejectedLayers)) {
    await writeFile(path.join(project, 'invalid', name + '.usda'), contents);
  }
  await writeFile(path.join(project, 'invalid', 'non-usdz.usdz'), zipSync({ 'out.usda': first }));
  const badCrc = Buffer.from(packageBytes);
  badCrc[64] ^= 1;
  await writeFile(path.join(project, 'invalid', 'checksum.usdz'), badCrc);
  await writeFile(path.join(project, 'invalid', '00-valid.usda'), first);
  const archive = Buffer.from(zipSync({ [`${canary}.usdz`]: packageBytes }));
  await writeFile(path.join(project, 'archive', 'source.zip'), archive);

  const safe = await graph('media', 'safe', 'safe');
  const strict = await graph('media', 'strict', 'uncompromising');
  const blocked = await graph('invalid', 'blocked', 'safe');
  const zip = await graph('archive', 'released-zip', 'uncompromising', true);
  const inspector = await node('metadata', 'Verified USD outputs');
  await wire(strict.cleaner, 'files', inspector, 'files');
  const preview = await request({ kind: 'metadataCleanerStatus', targetId: safe.cleaner });
  assert.equal(preview.plan.formats[0].output, 'GLB');
  for (const route of [safe, strict]) {
    const result = await clean(route.cleaner);
    assert.deepEqual([result.cleaned, result.failed], [count, 0], JSON.stringify(result));
    const publication = await publish(route);
    assert.equal(publication.value, count, JSON.stringify(publication));
  }
  const failed = await clean(blocked.cleaner);
  assert.deepEqual([failed.cleaned, failed.failed], [1, Object.keys(rejectedLayers).length + 3], JSON.stringify(failed));
  assert.equal((await publish(blocked)).error?.code, 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'blocked')), []);
  assert.equal((await clean(zip.cleaner)).cleaned, 1);
  assert.equal((await publish(zip)).value, 1);

  const bytes = await output('safe', 'file-0001.glb');
  for (const folder of ['safe', 'strict']) for (const name of ['file-0001.glb', 'file-0002.glb', 'file-0003.glb', 'file-0004.glb']) {
    assert.deepEqual(await output(folder, name), bytes);
  }
  const variants = unzipSync(await output('released-zip', 'file-0001.zip'));
  assert.deepEqual(Object.keys(variants), ['file-0001.glb']);
  assert.deepEqual(Buffer.from(variants['file-0001.glb']), bytes);
  assert(!bytes.includes(canary) && !bytes.includes('PRIVATE_RENAMED_SOURCE'));
  const basis = [1,0,0,0, 0,0,-1,0, 0,1,0,0, 0,0,0,1];
  verifyMesh(bytes, 1, basis);
  verifyMesh(await output('strict', 'file-0005.glb'), -1, basis);
  verifyMesh(await output('strict', 'file-0006.glb'), 1, [0.5,0,0,0, 0,0.5,0,0, 0,0,0.5,0, 0,0,0,1], true);

  const inspection = await request({ kind: 'runMetadata', request: { targetId: inspector, baseRevision: revision, operationId: randomUUID() } });
  const inventory = await request({ kind: 'metadataFiles', targetId: inspector, resultId: inspection.id, offset: 0, limit: 10 });
  assert.equal(inventory.files.length, count);
  assert(inventory.files.every(({ asset }) => /^file-\d+\.glb$/u.test(asset.name)));
  const validator = process.env.FORGE_GLTF_VALIDATOR;
  if (validator) {
    const { validateBytes } = await import(pathToFileURL(validator).href);
    for (const name of await readdir(path.join(project, 'strict', 'publication'))) {
      const report = await validateBytes(Uint8Array.from(await output('strict', name)), { uri: name });
      assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues));
    }
  }
  assert.deepEqual(await readFile(path.join(project, 'media', '01-layer.usda')), first);
  assert.deepEqual(await readFile(path.join(project, 'media', '04-package.usdz')), packageBytes);
  assert.deepEqual(await readFile(path.join(project, 'archive', 'source.zip')), archive);
  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(installation), perMode: count,
    inspectedRebuiltAssets: true, equivalentLayerEncodings: ['USDA', 'USDC', 'USDZ'], validatedTopologyNormalsUv: true,
    resetTransformStack: true, blockedInputs: failed.failed, archiveMemberVerified: true, metadataNonInterference: true,
    blenderReference: Boolean(reference), independentGltfValidator: Boolean(validator), sha256: createHash('sha256').update(bytes).digest('hex') }));
} finally {
  core.close();
}
