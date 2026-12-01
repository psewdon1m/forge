import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'metadata-editor-'));
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));

function usdz() {
  const name = Buffer.from('scene.usda');
  const scene = Buffer.from('#usda 1.0\ndef Cube "Example" {}\n');
  const local = Buffer.alloc(30);
  const pad = Buffer.alloc(64 - local.length - name.length);
  pad.writeUInt16LE(0x1986);
  pad.writeUInt16LE(pad.length - 4, 2);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc32(scene), 14);
  local.writeUInt32LE(scene.length, 18);
  local.writeUInt32LE(scene.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(pad.length, 28);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc32(scene), 16);
  central.writeUInt32LE(scene.length, 20);
  central.writeUInt32LE(scene.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + pad.length + scene.length, 16);
  return Buffer.concat([local, name, pad, scene, central, name, end]);
}

async function request(command) {
  const reply = await core.request(command);
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}
const revision = async () => (await request({ kind: 'view' })).revision;
const apply = async change => request({
  kind: 'apply', request: { baseRevision: await revision(), operationId: randomUUID(), change },
});

async function portal(typeId, label) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x: 0, y: 0 },
    content: { kind: 'portal', typeId, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
  return id;
}

function connect(nodeId, portId, targetId) {
  return apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId },
    target: { nodeId: targetId, portId: 'files' } });
}

async function inspect(targetId) {
  const result = await request({ kind: 'runMetadata', request: {
    targetId, baseRevision: await revision(), operationId: randomUUID(),
  } });
  const { files: [file] } = await request({ kind: 'metadataFiles', targetId, resultId: result.id, offset: 0, limit: 1 });
  return file;
}

try {
  await request({ kind: 'createIn', parent: run, title: 'Metadata' });
  const [input, edited, fbx, usd] = ['original.txt', 'edited.txt', 'model.fbx', 'model.usdz'].map(name => path.join(run, name));
  await Promise.all([
    writeFile(input, 'Initial content'),
    writeFile(edited, 'Changed content from Live Editor'),
    writeFile(fbx, '; FBX 7.4.0 project file\nFBXHeaderExtension: {\n FBXVersion: 7400\n Creator: "Fixture"\n}\n'),
    writeFile(usd, usdz()),
  ]);
  const { items: [original, fbxItem, usdItem] } = await request({ kind: 'importAssets', request: {
    operationId: randomUUID(), baseRevision: await revision(), paths: [input, fbx, usd], position: { x: 100, y: 100 },
  } });
  const editor = await portal('forge.simple-editor', 'Editor');
  const metadata = await portal('forge.metadata', 'Metadata');
  await connect(original.nodeId, 'file', editor);
  await connect(editor, 'files', metadata);
  assert.equal((await inspect(metadata)).asset.sha256, original.asset.sha256);
  const output = await request({ kind: 'liveEditorOutput', id: editor, version: original.asset.versionId, file: edited });
  const modified = await inspect(metadata);
  assert.equal(modified.asset.sha256, output.sha256);
  assert.equal(modified.inspection.fields.find(field => field.label === 'Source')?.value, 'Live Editor output');
  assert.equal(modified.inspection.fields.some(field => field.label === 'Path'), false);
  const fbxInspector = await portal('forge.metadata', 'FBX');
  await connect(fbxItem.nodeId, 'file', fbxInspector);
  const fbxResult = await inspect(fbxInspector);
  assert.equal(fbxResult.inspection.format, 'Autodesk FBX');
  assert.equal(fbxResult.inspection.fields.find(field => field.label === 'FBX version')?.value, '7400');
  const usdInspector = await portal('forge.metadata', 'USDZ');
  await connect(usdItem.nodeId, 'file', usdInspector);
  const usdResult = await inspect(usdInspector);
  assert.equal(usdResult.inspection.format, 'USDZ');
  assert.equal(usdResult.inspection.fields.find(field => field.label === 'Root layer')?.value, 'scene.usda');
  assert.deepEqual(usdResult.inspection.archiveEntries.map(entry => entry.name), ['scene.usda']);
  console.log('Metadata Live Editor and model classification PASS. Evidence: ' + run);
} finally {
  core.close();
}
