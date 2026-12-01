import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'metadata-editor-'));
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));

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
  const [input, edited] = ['original.txt', 'edited.txt'].map(name => path.join(run, name));
  await Promise.all([
    writeFile(input, 'Initial content'),
    writeFile(edited, 'Changed content from Live Editor'),
  ]);
  const { items: [original] } = await request({ kind: 'importAssets', request: {
    operationId: randomUUID(), baseRevision: await revision(), paths: [input], position: { x: 100, y: 100 },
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
  console.log('Editor output reaches the existing Metadata node PASS. Evidence: ' + run);
} finally {
  core.close();
}
