import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { templateLibrary } from '../apps/desktop/templates.mjs';

test('a template checks the current profile for installed components on every use', async () => {
  const folder = path.resolve('.local', 'qualification');
  await mkdir(folder, { recursive: true });
  const profile = await mkdtemp(path.join(folder, 'template-model-'));
  const nodeId = randomUUID();
  const element = { id: randomUUID(), kind: 'selectObject', position: { x: 18, y: 23 }, width: 320, height: 280,
    component: { kind: 'selectObject', prompt: 'glass', points: [], candidate: 0 } };
  const graph = { elements: [element], groups: [{ id: randomUUID(), members: [element.id] }], lines: [] };
  const view = { revision: 3, space: { nodes: [{ id: nodeId, content: { typeId: 'forge.pipeline', payload: JSON.stringify({ canvas: graph }) } }] } };
  let state = 'available';
  const library = templateLibrary(profile, async () => ({ ok: true, value: view }), undefined,
    async () => [{ id: 'sam3', state }]);
  const result = await library.save({ name: 'Mask', canvas: 'pipeline', baseRevision: 3, nodeId, graph });
  assert(result.ok);
  const selection = { id: result.value.id, canvas: 'pipeline' };
  assert.deepEqual((await library.load(selection)).value.missing, ['sam3']);
  state = 'installed';
  assert.deepEqual((await library.load(selection)).value.missing, []);
  assert.deepEqual((await library.load(selection)).value.graph, graph);
  await assert.rejects(library.load({ ...selection, canvas: 'space' }));
  await library.remove(selection);
});

test('a changed template file cannot start a partial paste', async () => {
  const folder = path.resolve('.local', 'qualification');
  await mkdir(folder, { recursive: true });
  const profile = await mkdtemp(path.join(folder, 'template-integrity-'));
  const asset = { versionId: randomUUID(), name: 'reference.txt', format: 'txt', bytes: 3,
    sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
  const node = { id: randomUUID(), position: { x: 0, y: 0 }, content: { kind: 'asset', asset } };
  const graph = { nodes: [node], groups: [{ id: randomUUID(), members: [node.id] }], links: [] };
  const request = async (_, command) => {
    if (command.kind === 'view') return { ok: true, value: { revision: 1, space: graph } };
    if (command.kind === 'templateAssets') return { ok: true, value: [asset] };
    assert.equal(command.kind, 'exportClipboardAsset');
    await writeFile(command.destination, 'abc');
    return { ok: true };
  };
  const library = templateLibrary(profile, request, (_, nodes) => nodes);
  const saved = await library.save({ canvas: 'space', name: 'Files', graph, baseRevision: 1 });
  assert(saved.ok);
  const id = saved.value.id;
  await writeFile(path.join(profile, 'Templates', id, asset.versionId + '.txt'), 'xyz');
  const result = await library.insert({}, { change: { templateId: id, position: { x: 50, y: 50 } } });
  assert(!result.ok);
  await library.remove({ id, canvas: 'space' });
});
