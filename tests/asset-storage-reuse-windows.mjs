import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { CoreClient } from '../apps/desktop/core-client.mjs';

assert.equal(process.platform, 'win32');
const root = fileURLToPath(new URL('../', import.meta.url));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'asset-storage-reuse-'));
const project = path.join(run, 'Project');
const outside = path.join(run, 'Outside');
const storyboard = path.join(project, 'storyboard');
const original = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
const video = await readFile(path.join(root, 'tests', 'fixtures', 'gallery-video', 'swatches-h264.mp4'));
const different = await readFile(path.join(root, 'tests', 'fixtures', 'gallery-video', 'swatches-vp8.webm'));
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
const id = () => randomUUID();

async function call(kind, fields = {}) {
  const response = await core.request({ kind, ...fields });
  assert.equal(response.ok, true, JSON.stringify(response.error));
  return response.value;
}
const view = () => call('view');
const apply = async change => call('apply', {
  request: { operationId: id(), baseRevision: (await view()).revision, change },
});
const portal = async (typeId, label, payload) => {
  const nodeId = id();
  await apply({ kind: 'add', node: { id: nodeId, label, position: { x: 20, y: 100 },
    content: { kind: 'portal', typeId, schemaVersion: 1, plainId: id(), payload: JSON.stringify(payload) } } });
  return nodeId;
};
const counts = () => readdir(path.join(project, 'assets')).then(paths => paths.length);
async function receive(source, target = {}) {
  const result = await call('importAssets', { ...target,
    request: { operationId: id(), baseRevision: (await view()).revision, position: { x: 100, y: 100 }, paths: [source] } });
  assert.ok(result.items[0].asset, JSON.stringify(result));
  return result.items[0];
}
async function assertExport(asset, expected) {
  const destination = path.join(run, id() + path.extname(asset.name));
  await call('exportClipboardAsset', { versionId: asset.versionId, destination });
  assert.deepEqual(await readFile(destination), expected);
}

try {
  await call('createIn', { parent: run, title: 'Project' });
  await Promise.all([mkdir(storyboard), mkdir(outside)]);
  const insidePng = path.join(storyboard, 'Sketch.png');
  const insideVideo = path.join(storyboard, 'Take.mp4');
  const outsidePng = path.join(outside, 'Renamed.png');
  const outsideVideo = path.join(outside, 'No format match.webm');
  await Promise.all([
    writeFile(insidePng, original),
    writeFile(insideVideo, video),
    writeFile(outsidePng, original),
    writeFile(outsideVideo, different),
  ]);
  const gallery = await portal('forge.gallery', 'Gallery', { items: [] });
  const directory = await portal('forge.directory', 'Directory', { folder: ['storyboard'] });
  const dataset = await portal('forge.dataset', 'Dataset', { columns: [], rows: [] });

  // The internal copy is found even before it has been explicitly registered.
  const image = await receive(outsidePng);
  assert.equal(await counts(), 0);
  assert.equal((await receive(insidePng, { galleryId: gallery })).asset.versionId, image.asset.versionId);
  assert.equal((await receive(outsidePng, { datasetCell: { nodeId: dataset, sheet: 0, row: 0, column: 0 } })).asset.versionId,
    image.asset.versionId);

  const external = await receive(outsideVideo);
  assert.equal(await counts(), 1);
  assert.equal((await receive(outsideVideo, { galleryId: gallery })).asset.versionId, external.asset.versionId);
  assert.equal((await receive(path.join(project, 'assets', 'asset-' + external.asset.versionId + '.webm'))).asset.versionId,
    external.asset.versionId);

  const linkId = id();
  await apply({ kind: 'connect', id: linkId,
    source: { nodeId: directory, portId: 'files' }, target: { nodeId: gallery, portId: 'files' } });
  let page = await call('galleryPage', { nodeId: gallery, offset: 0, limit: 10 });
  assert.equal(page.items.length, 3);
  const take = page.items.find(file => file.name === 'Take.mp4');
  assert.equal((await receive(insideVideo)).asset.versionId, take.versionId);
  assert.equal(await counts(), 1);
  await apply({ kind: 'disconnect', id: linkId });
  await apply({ kind: 'connect', id: id(),
    source: { nodeId: directory, portId: 'files' }, target: { nodeId: gallery, portId: 'files' } });
  assert.equal((await call('galleryPage', { nodeId: gallery, offset: 0, limit: 10 })).items.length, 3);

  const listed = await call('directoryList', { nodeId: directory, folder: ['storyboard'] });
  const file = listed.entries.find(item => item.name === 'Sketch.png');
  await call('directoryChange', { nodeId: directory, baseRevision: (await view()).revision,
    change: { kind: 'rename', parent: ['storyboard'], name: 'Sketch.png', version: file.version, newName: 'Panel.png' } });
  await assertExport(image.asset, original);
  await assertExport(take, video);
  assert.equal(await counts(), 1);

  // Imitate a version recorded by the former implementation without changing existing receipts or revisions.
  await call('close');
  const legacy = { ...take, assetId: id(), versionId: id(), name: 'Duplicate Take.mp4' };
  const legacyVideo = path.join(project, 'assets', 'asset-' + legacy.versionId + '.mp4');
  await copyFile(insideVideo, legacyVideo);
  const duplicate = { ...external.asset, assetId: id(), versionId: id() };
  await copyFile(outsideVideo, path.join(project, 'assets', 'asset-' + duplicate.versionId + '.webm'));
  const database = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
  try {
    for (const entry of [legacy, duplicate]) {
      database.prepare('INSERT INTO asset_versions VALUES(?, ?)').run(entry.versionId, JSON.stringify(entry));
    }
  } finally { database.close(); }
  await call('open', { directory: project });
  await apply({ kind: 'add', node: { id: id(), label: legacy.name, position: { x: 100, y: 400 },
    content: { kind: 'asset', asset: legacy } } });
  const revision = (await view()).revision;
  const compact = await call('compactAssets');
  assert.equal(compact.removedFiles, 2);
  assert.equal(compact.workingFileCopies, 1);
  assert.equal(compact.removedBytes, video.length + different.length);
  assert.equal((await call('compactAssets')).removedFiles, 0);
  assert.equal((await view()).revision, revision);
  assert.equal(await counts(), 1);
  await assertExport(legacy, video);
  await assertExport(duplicate, different);
  await apply({ kind: 'undo' });
  await apply({ kind: 'redo' });
  await assertExport(legacy, video);

  const current = (await view()).revision;
  const logical = path.join(run, 'logical.zip');
  const backup = await call('createBackup', { destination: logical, baseRevision: current });
  const raw = await call('archiveProject', { baseRevision: current });
  await call('close');
  const portable = path.join(run, 'Restored logical');
  await call('restoreBackup', { path: logical, destination: portable, archiveSha256: backup.archiveSha256 });
  await call('open', { directory: portable });
  await assertExport(legacy, video);
  await assertExport(image.asset, original);
  assert.equal((await readdir(path.join(portable, 'assets'))).length, 1);
  await call('close');
  const restored = path.join(run, 'Restored archive');
  await call('restoreArchive', { path: path.join(project, raw), destination: restored });
  await assertExport(legacy, video);
  await assertExport(duplicate, different);
  assert.equal((await readdir(path.join(restored, 'assets'))).length, 1);
  console.log('Project-relative imports, shared blobs, Gallery, Dataset, Directory, compaction, undo and both archive formats PASS.');
} finally { core.close(); }
