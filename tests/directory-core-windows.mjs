import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoreClient } from '../apps/desktop/core-client.mjs';

assert.equal(process.platform, 'win32');
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'directory-core-'));
const directory = path.join(run, 'Project');
const external = path.join(run, 'Outside');
await Promise.all([mkdir(directory), mkdir(external)]);
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
const nodeId = randomUUID();

async function ok(command) {
  const reply = await core.request(command);
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}

async function rejected(command, code) {
  const reply = await core.request(command);
  assert.equal(reply.ok, false);
  if (code) assert.equal(reply.error.code, code);
}

const listing = folder => ok({ kind: 'directoryList', nodeId, folder });
const change = (action, baseRevision = 1) => ({ kind: 'directoryChange', nodeId, baseRevision, change: action });
const entry = (list, name) => {
  const file = list.entries.find(item => item.name === name);
  assert.ok(file, name + ' must be in the listing');
  return file;
};

try {
  await ok({ kind: 'create', directory, title: 'Directory safety fixture' });
  await rejected({ kind: 'directoryList', nodeId, folder: [] }, 'INVALID_INPUT');
  await ok({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: 0, change: {
    kind: 'add', node: { id: nodeId, label: 'Directory', position: { x: 0, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.directory', schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } },
  } } });
  await mkdir(path.join(directory, 'assets'));
  await mkdir(path.join(directory, 'Materials'));
  await writeFile(path.join(directory, 'draft.txt'), 'Original');
  await writeFile(path.join(directory, 'occupied.txt'), 'Keep');
  const outsideFile = path.join(external, 'private.txt');
  await writeFile(outsideFile, 'Outside stays intact');
  await link(outsideFile, path.join(directory, 'hardlink.txt'));
  await symlink(external, path.join(directory, 'junction'), 'junction');
  for (const folder of [['assets'], ['.forge'], ['junction'], ['..'], ['draft.txt']]) {
    await rejected({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: 1,
      change: { kind: 'setDirectoryFolder', id: nodeId, folder } } });
  }

  const before = await listing([]);
  const browsed = await ok({ kind: 'directoryList', nodeId, folder: [], metadataOnly: true });
  assert.deepEqual(browsed.entries.map(({ name, kind, bytes }) => ({ name, kind, bytes })),
    before.entries.map(({ name, kind, bytes }) => ({ name, kind, bytes })));
  const browseSelection = { parent: [], name: 'draft.txt', version: entry(browsed, 'draft.txt').version };
  assert.match(browseSelection.version, /^browse:/);
  await rejected(change({ kind: 'rename', ...browseSelection, newName: 'Unverified.txt' }), 'DIRECTORY_CHANGED');
  await rejected(change({ kind: 'copy', entry: browseSelection, destination: [],
    destinationVersion: browsed.folderVersion, newName: 'Unverified.txt' }), 'DIRECTORY_CHANGED');
  assert.equal(await ok({ kind: 'directorySelectionVersion', nodeId, entry: browseSelection }),
    entry(before, 'draft.txt').version);
  for (const name of ['.forge', 'assets']) {
    assert.equal(before.entries.some(entry => entry.name === name), false);
    await rejected({ kind: 'directoryList', nodeId, folder: [name] }, 'INVALID_INPUT');
  }
  for (const name of ['junction', 'hardlink.txt']) {
    assert.equal(entry(before, name).kind, 'unavailable');
    assert.equal(entry(before, name).version, null);
    await rejected(change({ kind: 'delete', parent: [], name, version: 'forged' }));
  }
  for (const folder of [['junction'], ['..'], [external], ['Materials', '..']]) {
    await rejected({ kind: 'directoryList', nodeId, folder });
  }
  for (const name of ['CON.txt', 'file:stream', 'assets', '..', 'bad.']) {
    await rejected(change({ kind: 'createFolder', parent: [], folderVersion: before.folderVersion, name }), 'INVALID_INPUT');
    await rejected(change({ kind: 'createFile', parent: [], folderVersion: before.folderVersion, name }), 'INVALID_INPUT');
  }
  await rejected(change({ kind: 'createFolder', parent: [], folderVersion: before.folderVersion, name: 'Never' }, 0), 'REVISION_CONFLICT');
  await ok(change({ kind: 'createFolder', parent: [], folderVersion: before.folderVersion, name: 'New Folder' }));
  await rejected(change({ kind: 'createFolder', parent: [], folderVersion: before.folderVersion, name: 'Stale Folder' }), 'DIRECTORY_CHANGED');
  await rejected(change({ kind: 'createFile', parent: [], folderVersion: before.folderVersion, name: 'stale.txt' }), 'DIRECTORY_CHANGED');

  const source = path.join(directory, 'draft.txt');
  const fixedTime = new Date('2026-01-01T00:00:00Z');
  await utimes(source, fixedTime, fixedTime);
  const draft = entry(await listing([]), 'draft.txt');
  await writeFile(source, 'Modified');
  await utimes(source, fixedTime, fixedTime);
  await rejected(change({ kind: 'rename', parent: [], name: draft.name, version: draft.version, newName: 'revised.txt' }), 'DIRECTORY_CHANGED');
  const revised = entry(await listing([]), 'draft.txt');
  const originalFolder = await listing([]);
  await rejected(change({ kind: 'copy', entry: { parent: [], name: draft.name, version: draft.version },
    destination: [], destinationVersion: originalFolder.folderVersion, newName: 'stale-copy.txt' }), 'DIRECTORY_CHANGED');
  await rejected(change({ kind: 'copy', entry: { parent: [], name: revised.name, version: revised.version },
    destination: [], destinationVersion: originalFolder.folderVersion, newName: 'occupied.txt' }));
  await rejected(change({ kind: 'rename', parent: [], name: revised.name, version: revised.version, newName: 'occupied.txt' }));
  assert.equal(await readFile(path.join(directory, 'occupied.txt'), 'utf8'), 'Keep');
  await ok(change({ kind: 'rename', parent: [], name: revised.name, version: revised.version, newName: 'revised.txt' }));
  const ready = entry(await listing([]), 'revised.txt');
  const destination = ['Materials'];
  const materials = await listing(destination);
  await ok(change({ kind: 'move', parent: [], name: ready.name, version: ready.version, destination, destinationVersion: materials.folderVersion }));
  assert.equal(await readFile(path.join(directory, ...destination, 'revised.txt'), 'utf8'), 'Modified');
  const fullFolder = entry(await listing([]), 'Materials');
  await rejected(change({ kind: 'delete', parent: [], name: fullFolder.name, version: fullFolder.version }));
  const nested = entry(await listing(destination), 'revised.txt');
  await ok(change({ kind: 'delete', parent: destination, name: nested.name, version: nested.version }));
  assert.deepEqual(await readdir(path.join(directory, ...destination)), []);
  const emptyFolder = entry(await listing([]), 'Materials');
  await ok(change({ kind: 'rename', parent: [], name: emptyFolder.name, version: emptyFolder.version, newName: 'Renamed folder' }));
  const renamed = entry(await listing([]), 'Renamed folder');
  await ok(change({ kind: 'delete', parent: [], name: renamed.name, version: renamed.version }));
  const blocked = path.join(directory, 'Blocked');
  await mkdir(blocked);
  await writeFile(path.join(blocked, 'local.txt'), 'Local');
  await symlink(external, path.join(blocked, 'outside'), 'junction');
  const rootWithBlocked = await listing([]);
  const blockedVersion = entry(rootWithBlocked, 'Blocked').version;
  await rejected(change({ kind: 'copy', entry: { parent: [], name: 'Blocked', version: blockedVersion },
    destination: [], destinationVersion: rootWithBlocked.folderVersion, newName: 'Partial' }));
  assert.ok(!(await readdir(directory)).includes('Partial'));
  assert.ok(!(await readdir(path.join(directory, '.forge'))).some(name => name.startsWith('directory-copy-')));
  await rejected(change({ kind: 'copy', entry: { parent: [], name: 'Blocked', version: blockedVersion },
    destination: ['Blocked'], destinationVersion: (await listing(['Blocked'])).folderVersion, newName: 'Self' }), 'INVALID_INPUT');
  assert.equal(await readFile(outsideFile, 'utf8'), 'Outside stays intact');
  assert.deepEqual(await readdir(external), ['private.txt']);
  assert.equal((await ok({ kind: 'view' })).revision, 1);
  await ok({ kind: 'close' });
  await ok({ kind: 'open', directory });
  assert.ok(entry(await listing([]), 'New Folder'));

  let revision = 1;
  const apply = async change => {
    await ok({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } });
    revision++;
  };
  const large = path.join(directory, 'Large');
  const groups = ['first', 'second', 'third'];
  const putFiles = async (folder, from, count) => {
    for (let start = from; start < from + count; start += 64) {
      const batch = Math.min(64, from + count - start);
      await Promise.all(Array.from({ length: batch }, (_, index) =>
        writeFile(path.join(folder, 'item-' + (start + index) + '.txt'), '1234')));
    }
  };
  for (const name of groups) {
    const folder = path.join(large, name);
    await mkdir(folder, { recursive: true });
    await putFiles(folder, 0, 1680);
  }
  await link(outsideFile, path.join(large, 'hardlink.txt'));
  await symlink(external, path.join(large, 'junction'), 'junction');
  await apply({ kind: 'setDirectoryFolder', id: nodeId, folder: ['Large'] });
  const note = randomUUID();
  await apply({ kind: 'add', node: { id: note, label: 'Totals', position: { x: 400, y: 0 },
    content: { kind: 'note', text: 'Directory totals' } } });
  const connect = async (sourcePort, targetId, targetPort) => {
    const id = randomUUID();
    await apply({ kind: 'connect', id, source: { nodeId, portId: sourcePort },
      target: { nodeId: targetId, portId: targetPort } });
    return id;
  };
  const countLink = await connect('fileCount', note, 'text');
  const sizeLink = await connect('folderSize', note, 'text');
  const metric = linkId => ok({ kind: 'linkedText', targetId: note, linkId });
  assert.equal((await metric(countLink)).text, '5040');
  assert.equal((await metric(sizeLink)).text, '20160');
  const metadata = randomUUID();
  await apply({ kind: 'add', node: { id: metadata, label: 'Metadata', position: { x: 400, y: 180 },
    content: { kind: 'portal', typeId: 'forge.metadata', schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
  const fileLink = await connect('files', metadata, 'files');
  await rejected({ kind: 'linkedAssets', targetId: metadata, linkId: fileLink, offset: 0, limit: 10 }, 'INVALID_INPUT');

  await putFiles(path.join(large, 'first'), 1680, 321);
  await rejected({ kind: 'directoryList', nodeId, folder: ['Large', 'first'], metadataOnly: true }, 'INVALID_INPUT');
  const start = performance.now();
  assert.equal((await metric(countLink)).text, '5361');
  assert.equal((await metric(sizeLink)).text, '21444');
  const largeTotalsMs = Math.round(performance.now() - start);
  const setExcluded = (folder, excluded) => apply({ kind: 'setDirectoryExclusion', id: nodeId, folder, excluded });
  await setExcluded(['large', 'FIRST'], true);
  await setExcluded(['Large', 'second'], true);
  await ok({ kind: 'close' });
  await ok({ kind: 'open', directory });
  assert.equal((await metric(countLink)).text, '1680');
  assert.equal((await metric(sizeLink)).text, '6720');
  const filtered = await ok({ kind: 'linkedAssets', targetId: metadata, linkId: fileLink, offset: 0, limit: 10 });
  assert.equal(filtered.total, 1680);
  assert.ok(filtered.items.every(item => item.name.startsWith('Large/third/')));
  await setExcluded(['Large', 'SECOND'], false);
  assert.equal((await metric(countLink)).text, '3360');
  await setExcluded(['Large', 'first'], false);
  assert.equal((await metric(countLink)).text, '5361');
  const gallery = randomUUID();
  await apply({ kind: 'add', node: { id: gallery, label: 'Gallery', position: { x: 400, y: 360 },
    content: { kind: 'portal', typeId: 'forge.gallery', schemaVersion: 1, plainId: randomUUID(), payload: '{"items":[]}' } } });
  const mediaSubfolder = path.join(directory, 'Gallery selection', 'Gallery media');
  await mkdir(mediaSubfolder, { recursive: true });
  const video = await readFile(path.join(root, 'tests', 'fixtures', 'gallery-video', 'swatches-h264.mp4'));
  const image = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
  await Promise.all([
    writeFile(path.join(directory, 'Outside selection.png'), image),
    writeFile(path.join(mediaSubfolder, 'Clip.mp4'), video),
    writeFile(path.join(mediaSubfolder, 'Ignore.txt'), 'Text document'),
    writeFile(path.join(directory, 'Gallery selection', 'Grid.png'), image),
  ]);
  await apply({ kind: 'setDirectoryFolder', id: nodeId, folder: ['Gallery selection'] });
  const galleryPage = () => ok({ kind: 'galleryPage', nodeId: gallery, offset: 0, limit: 10 });
  const galleryLink = await connect('files', gallery, 'files');
  const imported = (await galleryPage()).items;
  assert.deepEqual(imported.map(asset => asset.name).sort(), ['Clip.mp4', 'Grid.png']);
  await apply({ kind: 'undo' });
  assert.equal((await galleryPage()).items.length, 0);
  assert.equal((await ok({ kind: 'view' })).space.links.some(link => link.id === galleryLink), false);
  await apply({ kind: 'redo' });
  assert.deepEqual((await galleryPage()).items, imported);
  assert.equal((await ok({ kind: 'view' })).space.links.some(link => link.id === galleryLink), true);
  await apply({ kind: 'disconnect', id: galleryLink });
  assert.deepEqual((await galleryPage()).items, imported);
  const secondGallery = randomUUID();
  await apply({ kind: 'add', node: { id: secondGallery, label: 'Images only', position: { x: 800, y: 360 },
    content: { kind: 'portal', typeId: 'forge.gallery', schemaVersion: 1, plainId: randomUUID(), payload: '{"items":[]}' } } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: gallery, portId: 'images' },
    target: { nodeId: secondGallery, portId: 'files' } });
  const secondPage = await ok({ kind: 'galleryPage', nodeId: secondGallery, offset: 0, limit: 10 });
  assert.deepEqual(secondPage.items, imported.filter(asset => asset.format === 'png'));

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    platform: process.platform, forbiddenEscapeAndInternalStorage: true, junctionAndHardlinkRefused: true,
    staleProjectAndFolderRejected: true, sameSizeContentChangeWithRestoredMtimeRejected: true,
    overwriteRefused: true, createRenameMoveDeleteVerified: true, nonemptyDeleteRejected: true, recursiveCopyRollsBackOnLinkedEntry: true,
    outsideUntouched: true, noGraphRevisionForFilesystemOperations: true, directoryPortalPersists: true,
    fastListingPreservesPolicy: true, mutationRequiresStrongSelection: true,
    galleryInputUsesSelectedFolderAndUndo: true,
    totalsAboveCollectionAndFolderLimits: true, largeFileCount: 5361, largeFolderBytes: 21444, largeTotalsMs,
    multipleExclusionsPersistAndPruneBeforeCollectionLimits: true,
  }, null, 2) + '\n');
  console.log('Directory Core on Windows PASS. Evidence: ' + run);
} finally {
  core.close();
}
