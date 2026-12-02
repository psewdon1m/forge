import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'metadata-cleaner-expanded-'));
const project = path.join(run, 'Cleaner formats');
const input = path.join(project, 'inputs');
const output = path.join(run, 'outputs');
const marker = 'FORGE_PRIVATE_AUTHOR_2197';
const exiftool = process.env.FORGE_METADATA_EXIFTOOL;
const ffmpeg = process.env.FORGE_MEDIA_FFMPEG;
const python = process.env.FORGE_METADATA_USD_PYTHON;
const blender = process.env.FORGE_BLENDER;
const generatedFixtures = process.argv.includes('--generated-fixtures');
const mode = process.argv.includes('--full') ? 'full' : 'balance';

const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
const hash = data => createHash('sha256').update(data).digest('hex');
const fixturePng = path.join(root, 'tests', 'fixtures', 'forge-test-grid.png');
const u32 = n => { const buf = Buffer.alloc(4); buf.writeUInt32LE(n); return buf; };
const u64 = n => { const buf = Buffer.alloc(8); buf.writeBigUInt64LE(BigInt(n)); return buf; };

function invoke(program, args, options) {
  assert(program, JSON.stringify(args));
  return execFileSync(program, args, { windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024, ...options });
}

function glb(json, bin) {
  const source = Buffer.from(JSON.stringify(json));
  const padding = Buffer.alloc((4 - source.length % 4) % 4, ' ');
  const length = source.length + padding.length;
  return Buffer.concat([Buffer.from('glTF'), u32(2), u32(28 + length + bin.length), u32(length),
    Buffer.from('JSON'), source, padding, u32(bin.length), Buffer.from('BIN\0'), bin]);
}

function binaryFbx(version) {
  const header = Buffer.concat([Buffer.from('Kaydara FBX Binary  \0\x1a\0'), u32(version)]);
  const size = version < 7500 ? u32 : u64;
  const padding = Buffer.alloc(size(0).length * 3 + 1);
  const string = value => Buffer.concat([Buffer.from('S'), u32(Buffer.byteLength(value)), Buffer.from(value)]);
  function node(offset, name, properties, nested) {
    const values = Buffer.concat(properties);
    const start = offset + padding.length + name.length + values.length;
    const children = [];
    for (const add of nested) children.push(add(start + children.reduce((length, item) => length + item.length, 0)));
    if (children.length) children.push(padding);
    const body = Buffer.concat(children);
    return Buffer.concat([size(start + body.length), size(properties.length), size(values.length),
      Buffer.from([name.length]), Buffer.from(name), values, body]);
  }
  const tree = node(header.length, 'FBXHeaderExtension', [], [
    offset => node(offset, 'Creator', [string(marker)], []),
    offset => node(offset, 'SceneInfo', [], [offset => node(offset, 'Title', [string(marker)], [])]),
  ]);
  const scene = node(header.length + tree.length, 'Objects', [], [
    offset => node(offset, 'Model', [string('GeometryAnchor')], []),
  ]);
  return Buffer.concat([header, tree, scene, padding]);
}

function addOgawaMarker(source) {
  assert(source.subarray(0, 5).equals(Buffer.from('Ogawa')));
  const pos = Number(source.readBigUInt64LE(8));
  const entry = pos + 8 + 3 * 8;
  const old = source.readBigUInt64LE(entry) & ((1n << 63n) - 1n);
  assert(old > 0n, 'expected a real archive metadata block');
  const oldAt = Number(old);
  const length = Number(source.readBigUInt64LE(oldAt));
  const metadata = Buffer.from('comment=' + marker + ';application=Forge qualification');
  assert(length >= metadata.length, String(length));
  metadata.copy(source, oldAt + 8);
  source.fill(0x78, oldAt + 8 + metadata.length, oldAt + 8 + length);
  return source;
}

async function request(command) {
  const result = await core.request(command);
  assert(result.ok, JSON.stringify(result.error));
  return result.value;
}

try {
  await request({ kind: 'createIn', parent: run, title: path.basename(project) });
  await Promise.all([mkdir(input), mkdir(output)]);
  const tiff = path.join(input, 'Landscape.TIF');
  invoke(ffmpeg, ['-v', 'error', '-i', fixturePng, '-frames:v', '1', '-threads', '1', tiff]);
  const cameraInputs = [tiff];
  const rawNames = new Set();
  const originals = [['FORGE_CLEANER_RAW', 'Sensor.RAF'], ['FORGE_CLEANER_HEIC', 'Still.HEIC'], ['FORGE_CLEANER_PSD', 'Layers.PSD']];
  for (const [env, name] of generatedFixtures ? [] : originals) {
    assert(process.env[env], 'Provide a representative original in ' + env);
    const destination = path.join(input, name);
    await copyFile(process.env[env], destination);
    cameraInputs.push(destination);
    if (env === 'FORGE_CLEANER_RAW') rawNames.add(name);
  }
  for (const photo of cameraInputs) {
    const isPsd = path.extname(photo) === '.PSD';
    invoke(exiftool, ['-overwrite_original', '-XMP-dc:Creator=' + marker, '-XMP-dc:Title=' + marker,
      ...(isPsd ? [] : ['-EXIF:Artist=' + marker, '-GPSLatitude=42.5', '-GPSLatitudeRef=N', '-GPSLongitude=21.25', '-GPSLongitudeRef=E']),
      photo]);
    assert(invoke(exiftool, ['-j', '-XMP:Creator', photo]).includes(marker), photo);
  }
  const extraRawDir = process.env.FORGE_CLEANER_EXTRA_RAW_DIR;
  if (!generatedFixtures && extraRawDir) {
    for (const name of await readdir(extraRawDir)) {
      const photo = path.join(input, name);
      await copyFile(path.join(extraRawDir, name), photo);
      invoke(exiftool, ['-overwrite_original', '-XMP-dc:Creator=' + marker, photo]);
      assert(invoke(exiftool, ['-j', '-XMP:Creator', photo]).includes(marker), photo);
      cameraInputs.push(photo);
      rawNames.add(name);
    }
  }
  const tiffAlias = path.join(input, 'Landscape.TIFF');
  await copyFile(tiff, tiffAlias);
  cameraInputs.push(tiffAlias);
  if (!generatedFixtures) {
    const heif = path.join(input, 'Still.HEIF');
    await copyFile(path.join(input, 'Still.HEIC'), heif);
    cameraInputs.push(heif);
  }
  const usd = `#usda 1.0
(
    "${marker}"
    customLayerData = {
        string author = "${marker}"
    }
    upAxis = "Z"
    defaultPrim = "Root"
)
# ${marker}
def Xform "Root" (
    doc = "${marker}"
    customData = {
        string author = "${marker}"
    }
)
{
    double3 xformOp:translate = (1, 2, 3)
    uniform token[] xformOpOrder = ["xformOp:translate"]
}
`;
  const json = {
    asset: { version: '2.0', generator: marker, copyright: marker, extensions: { KHR_xmp_json_ld: { packet: 0 } } },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'GeometryAnchor', extras: { author: marker }, mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: 'VEC3', min: [0, 0, 0], max: [0, 0, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 12 }], buffers: [{ byteLength: 12 }], extensionsUsed: ['KHR_xmp_json_ld'],
    extensions: { KHR_xmp_json_ld: { packets: [{ 'dc:creator': marker }] } },
  };
  const point = Buffer.alloc(12);
  const texture = await readFile(fixturePng);
  const taggedTexture = Buffer.concat([texture, Buffer.from(marker)]);
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('${marker}'),'2;1');
FILE_NAME('${marker}','2026-01-01T00:00:00',('${marker}'),('${marker}'),'${marker}','${marker}','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
/* ${marker} */
#1=CARTESIAN_POINT('GeometryAnchor',(1.,2.,3.));
ENDSEC;
END-ISO-10303-21;
`;
  const fixture = {
    'Model.OBJ': Buffer.from('# ' + marker + '\nmtllib material.mtl\no GeometryAnchor\nv 1.0 2.0 3.0\n'),
    'Model.GLTF': Buffer.from(JSON.stringify({ ...json, buffers: [{ byteLength: 12, uri: 'data:application/octet-stream;base64,' + point.toString('base64') }],
      images: [{ uri: 'data:image/png;base64,' + taggedTexture.toString('base64') }] })),
    'Model.GLB': glb(json, point),
    'Text.FBX': Buffer.from(`; ${marker}\nFBXHeaderExtension: {\n Creator: "${marker}"\n SceneInfo: "SceneInfo::GlobalInfo", "UserData" {\n MetaData: {\n Title: "${marker}"\n }\n Properties70: {\n P: "Original|FileName", "KString", "", "", "${marker}"\n }\n }\n}\nObjects: {\n Model: 1, "Model::GeometryAnchor", "Null" {}\n}\n`),
    'Binary7400.FBX': binaryFbx(7400),
    'Binary7500.FBX': binaryFbx(7500),
    'Scene.USDA': Buffer.from(usd),
    'Scene.USDZ': zipSync({ 'scene.usda': Buffer.from(usd), 'texture.png': taggedTexture }, { level: 0 }),
    'Model.STP': Buffer.from(step),
    'Model.STEP': Buffer.from(step),
    'Invalid.HEIC': Buffer.from('not a HEIC container'),
    'Legacy.ABC': Buffer.from('\x89HDF\r\n\x1a\n', 'latin1'),
  };
  await Promise.all(Object.entries(fixture).map(([name, bytes]) => writeFile(path.join(input, name), bytes)));
  const usdBinary = path.join(input, 'Binary.USDC');
  const usdGeneric = path.join(input, 'Binary.USD');
  invoke(python, ['-I', '-c', 'from pxr import Sdf; import sys; assert Sdf.Layer.FindOrOpen(sys.argv[1]).Export(sys.argv[2])',
    path.join(input, 'Scene.USDA'), usdBinary]);
  await copyFile(usdBinary, usdGeneric);
  const realAlembic = path.join(input, 'Animation.ABC');
  const realFbx = path.join(input, 'SceneExport.FBX');
  if (!generatedFixtures) {
    const generation = path.join(run, 'blender-generate.py');
    await writeFile(generation, `import bpy, sys
a, f = sys.argv[-2:]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add()
o = bpy.context.object
o.name = 'GeometryAnchor'
o.location.x = 1
o.keyframe_insert(data_path='location', frame=1)
o.location.x = 2
o.keyframe_insert(data_path='location', frame=3)
bpy.ops.wm.alembic_export(filepath=a, start=1, end=3, as_background_job=False)
bpy.ops.export_scene.fbx(filepath=f)`);
    invoke(blender, ['--background', '--factory-startup', '--python-exit-code', '51', '--python', generation, '--', realAlembic, realFbx]);
    await writeFile(realAlembic, addOgawaMarker(await readFile(realAlembic)));
  }

  const inputs = await Promise.all((await readdir(input)).map(async name => [name, hash(await readFile(path.join(input, name)))]));
  let revision = (await request({ kind: 'view' })).revision;
  async function apply(change) {
    ({ revision } = await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } }));
  }
  async function portal(type, payload = {}) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: type, position: { x: 0, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
    } } });
    return id;
  }
  async function connect(source, from, target, to) {
    const id = randomUUID();
    await apply({ kind: 'connect', id, source: { nodeId: source, portId: from }, target: { nodeId: target, portId: to } });
    return id;
  }
  const cleaner = await portal('metadata-cleaner', { config: { mode } });
  const directory = await portal('directory', { folder: ['inputs'] });
  const report = await portal('dataset');
  const saver = await portal('saver');
  await connect(directory, 'files', cleaner, 'files');
  await connect(cleaner, 'data', report, 'data');
  const link = await connect(cleaner, 'files', saver, 'files');
  const result = await request({ kind: 'runMetadataCleaner', targetId: cleaner, operationId: randomUUID() });
  const table = await request({ kind: 'datasetWorkbook', nodeId: report });
  await writeFile(path.join(run, 'report.json'), JSON.stringify({ result, table }, null, 2));
  assert.equal(result.total, inputs.length);
  assert.equal(result.mode, mode);
  const problemFiles = ['Invalid.HEIC', 'Legacy.ABC'];
  assert.equal(result.failed, problemFiles.length, JSON.stringify(table.workbook.sheets[1].rows.filter(row =>
    row.cells[2] === 'Name' || row.cells[2] === 'Detail')));
  const assets = await request({ kind: 'linkedAssets', targetId: saver, linkId: link, offset: 0, limit: 100 });
  assert.deepEqual(assets.items.map(item => item.name).sort(), inputs.map(([name]) => name).filter(name => !problemFiles.includes(name)).sort());
  const equalRenderedPixels = [];
  for (const asset of assets.items) {
    const dest = path.join(output, asset.name);
    await request({ kind: 'exportLinkedWorkflowFile', targetId: saver, linkId: link, sourceRevision: assets.sourceRevision,
      versionId: asset.versionId, destination: dest });
    const data = await readFile(dest);
    assert(!data.includes(marker), asset.name);
    assert.equal(hash(await readFile(path.join(input, asset.name))), inputs.find(([name]) => name === asset.name)[1], asset.name);
    if (cameraInputs.some(photo => path.basename(photo) === asset.name)) {
      const tags = invoke(exiftool, ['-j', '-n', '-FileType', '-XMP:Creator', '-Artist', '-GPSLatitude', '-GPSLongitude', dest]);
      assert(!tags.includes(marker) && !tags.includes('GPSLatitude') && !tags.includes('GPSLongitude'), tags.toString());
      if (mode === 'balance') {
        const original = path.join(input, asset.name);
        const pixels = (source, options) => invoke(ffmpeg, ['-v', 'error', '-i', source, '-frames:v', '1', '-threads', '1',
          '-c:v', 'rawvideo', '-pix_fmt', 'rgba', '-f', 'framehash', 'pipe:1'], options).toString();
        if (rawNames.has(asset.name)) {
          for (const tag of ['JpgFromRaw', 'PreviewImage', 'ThumbnailImage']) {
            const before = invoke(exiftool, ['-b', '-' + tag, original]);
            if (before[0] !== 0xff || before[1] !== 0xd8) continue;
            const after = invoke(exiftool, ['-b', '-' + tag, dest]);
            assert.equal(pixels('pipe:0', { input: after }), pixels('pipe:0', { input: before }), asset.name);
            equalRenderedPixels.push(asset.name + ' (embedded preview)');
            break;
          }
        } else {
          assert.equal(pixels(dest), pixels(original), asset.name);
          equalRenderedPixels.push(asset.name);
        }
      }
    }
    if (asset.name === 'Layers.PSD') {
      const layers = bytes => {
        const resources = 30 + bytes.readUInt32BE(26);
        const offset = resources + 4 + bytes.readUInt32BE(resources);
        return { offset, length: bytes.readUInt32BE(offset) };
      };
      const composite = bytes => {
        const { offset, length } = layers(bytes);
        return bytes.subarray(offset + 4 + length);
      };
      const source = await readFile(path.join(input, asset.name));
      assert.equal(layers(data).length, 0);
      assert.deepEqual(composite(data), composite(source));
    }
    if (asset.name === 'Model.GLB') {
      const end = 20 + data.readUInt32LE(12);
      assert.deepEqual(data.subarray(end + 8), point);
      assert.equal(JSON.parse(data.subarray(20, end)).nodes[0].name, mode === 'full' ? undefined : 'GeometryAnchor');
    }
    if (asset.name === 'Model.GLTF') {
      const scene = JSON.parse(data);
      assert.equal(scene.nodes[0].name, mode === 'full' ? undefined : 'GeometryAnchor');
      assert.deepEqual(Buffer.from(scene.images[0].uri.split(',')[1], 'base64'), texture);
    }
    if (asset.name === 'Model.STP') assert(data.includes("#1=CARTESIAN_POINT('GeometryAnchor',(1.,2.,3.));"));
    if (asset.name === 'Scene.USDZ') {
      const index = 30 + data.readUInt16LE(26) + data.readUInt16LE(28);
      assert.equal(index % 64, 0);
      const entries = unzipSync(data);
      assert(!Buffer.from(entries['scene.usda']).includes(marker));
      assert.deepEqual(Buffer.from(entries['texture.png']), texture);
    }
  }
  const usdVerification = `from pxr import Sdf
import sys
for f in sys.argv[1:]:
    layer = Sdf.Layer.FindOrOpen(f)
    assert layer and not layer.comment and not layer.customLayerData
    prim = layer.GetPrimAtPath('/Root')
    assert prim and not dict(prim.customData)
    assert tuple(prim.attributes['xformOp:translate'].default) == (1, 2, 3)`;
  invoke(python, ['-I', '-c', usdVerification, ...['Scene.USDA', 'Binary.USDC', 'Binary.USD', 'Scene.USDZ'].map(name => path.join(output, name))]);
  if (!generatedFixtures) {
    const geometry = path.join(run, 'blender-verify.py');
    await writeFile(geometry, `import bpy, sys
def snapshot(source):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if source.lower().endswith('.abc'):
        bpy.ops.wm.alembic_import(filepath=source, as_background_job=False)
    else:
        bpy.ops.import_scene.fbx(filepath=source)
    mesh = bpy.data.objects['GeometryAnchor']
    assert len(mesh.data.vertices) == 8
    assert len(mesh.data.polygons) == 6
    samples = []
    for frame in (1, 2, 3):
        bpy.context.scene.frame_set(frame)
        evaluated = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
        samples.append(tuple(evaluated.matrix_world.translation))
    return samples
original_abc, clean_abc, original_fbx, clean_fbx = sys.argv[-4:]
for original, cleaned in [(original_abc, clean_abc), (original_fbx, clean_fbx)]:
    expected = snapshot(original)
    assert expected[0] != expected[-1]
    assert snapshot(cleaned) == expected`);
    invoke(blender, ['--background', '--factory-startup', '--python-exit-code', '51', '--python', geometry, '--',
      realAlembic, path.join(output, 'Animation.ABC'), realFbx, path.join(output, 'SceneExport.FBX')]);
  }
  await writeFile(path.join(run, 'verified.json'), JSON.stringify({ accepted: assets.items.map(asset => asset.name), problemFiles,
    equalRenderedPixels,
    blenderGeometryVerified: !generatedFixtures, openUsdVerified: true }, null, 2));
  console.log('Metadata Cleaner ' + mode + ' extended Windows PASS (' + inputs.length + ' inputs). Evidence: ' + run);
} catch (error) {
  console.error('Metadata Cleaner extended formats failed. Evidence: ' + run);
  throw error;
} finally {
  core.close();
}
