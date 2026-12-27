import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile, readFile, rename, readdir } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'revision-'));
const project = path.join(run, 'Revision sources');
const original = path.join(run, 'source.txt');
const relocated = path.join(run, 'renamed.txt');
const content = 'Original bytes for a Documentation snapshot';
await writeFile(original, content);
const executable = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
const tar = (...args) => execFileSync(executable, args, { encoding: 'utf8', windowsHide: true });
const app = await _electron.launch({ executablePath: electron, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
const page = await app.firstWindow();
page.setDefaultTimeout(15_000);
await page.setViewportSize({ width: 1440, height: 900 });
const button = name => page.getByRole('button', { name, exact: true });
const call = async (method, input) => {
  const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
};
const view = () => call('view', { renderEditorOutputs: false });
const choose = files => app.evaluate(({ dialog }, paths) => {
  dialog.showOpenDialog = async (_, options) => {
    const selected = paths[options.title] ?? paths.default;
    return { canceled: !selected, filePaths: selected ? [selected] : [] };
  };
}, files);
const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
const add = async (kind, x, payload = {}) => {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label: kind, position: { x, y: 100 },
    content: { kind: 'portal', typeId: 'forge.' + kind, plainId: randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload) } } });
  return id;
};
const apply = async change => {
  const current = await view();
  return call('apply', { projectId: current.space.projectId, operationId: randomUUID(), baseRevision: current.revision, change });
};
const connect = (from, port, to, input) => apply({ kind: 'connect', id: randomUUID(),
  source: { nodeId: from, portId: port }, target: { nodeId: to, portId: input } });

try {
  await choose({ default: run });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Revision sources');
  await button('Create project').click();
  await expect(button('Import files')).toBeEnabled();
  const projectId = (await view()).space.projectId;
  await choose({ default: original });
  const imported = await call('importAssets', { projectId, baseRevision: (await view()).revision, operationId: randomUUID(),
    position: { x: 40, y: 100 } });
  const asset = imported.items[0];
  assert(asset.asset, JSON.stringify(asset));
  const target = await add('documents', 400);
  const manifest = async () => JSON.parse((await view()).space.nodes.find(node => node.id === target).content.payload);
  const saver = await add('saver', 700);
  const signal = await add('signal-button', 1000);
  await apply({ kind: 'groupSelection', id: randomUUID(), ids: [target, saver],
    frame: { position: { x: 365, y: 50 }, size: { width: 615, height: 500 } } });
  await connect(target, 'archive', saver, 'files');
  await connect(target, 'exportPath', saver, 'exportPath');
  await connect(signal, 'signal', target, 'trigger');
  await connect(target, 'signal', saver, 'trigger');
  await mkdir(path.join(project, '.history', 'notes'), { recursive: true });
  await writeFile(path.join(project, '.history', 'notes', 'original.md'), 'A nested history entry');
  await mkdir(path.join(project, '.docs', 'archive'), { recursive: true });
  await writeFile(path.join(project, '.docs', 'archive', 'old.zip'), 'An earlier archive');
  await chromeCommand(page, 'File', 'Close Project');
  await choose({ default: project });
  await button('Open project').click();
  await expect(button('Import files')).toBeEnabled();
  await button('Fit all').click();
  await card(target).locator('.card-head').dblclick();
  const sources = page.getByRole('group', { name: 'Sources', exact: true });
  const boxes = sources.getByRole('checkbox');
  await expect(boxes).toHaveCount(3);
  await expect(boxes.first()).toBeChecked();
  await expect(sources.locator('small')).toHaveCount(3);
  await expect(sources.locator('small').nth(1)).toHaveText(/4 files · ≈/);
  await boxes.first().uncheck();
  await expect(button('Save workflow settings')).toBeDisabled();
  await boxes.nth(1).check();
  await button('Save workflow settings').click();
  await expect.poll(async () => (await manifest()).config.revisionSources).toBe(2);
  await button('Back').click();
  const runSignal = () => call('runWorkflow', { projectId, nodeId: signal });
  const archives = new Map();
  const snapshots = new Map();
  for (const mask of [2, 4, 6, 3, 1, 5, 7]) {
    if (mask === 1) await connect(asset.nodeId, 'file', target, 'files');
    if (mask !== 2) await apply({ kind: 'editWorkflow', id: target, config: { revisionSources: mask } });
    const before = await view();
    snapshots.set(mask, before.space);
    const result = await runSignal();
    assert.equal(result.failed, 0, 'Export ' + mask + ' failed');
    const saved = await manifest();
    assert.equal(saved.output.length, (mask & 1) && mask !== 3 ? 1 : 0);
    const archive = path.join(project, '.docs', 'archive', saved.archiveName);
    archives.set(mask, archive);
    const entries = tar('-tf', archive).trim().split(/\r?\n/);
    assert.deepEqual([...new Set(entries.map(name => name.split('/')[0]))].sort(),
      ['.docs', '.forge', '.history'].filter((_, index) => mask & (1 << index)));
    assert(!entries.some(name => name.endsWith('.zip') || name.includes('assets/')));
    if (mask === 3) assert(entries.includes('.docs/'));
    else if (mask & 1) assert.equal(tar('-xOf', archive, '.docs/source.txt'), content);
    if (mask & 4) assert.equal(tar('-xOf', archive, '.history/notes/original.md'), 'A nested history entry');
    if (mask & 2) {
      const index = JSON.parse(tar('-xOf', archive, '.forge/manifest.json'));
      assert.equal(index.sourceRevision, before.revision);
      assert.equal(index.sourceProjectId, projectId);
      const assets = JSON.parse(tar('-xOf', archive, '.forge/assets.json'));
      assert.equal(assets.length, 1);
      assert.equal(assets[0].asset.sha256, asset.asset.sha256);
      assert.equal(assets[0].original, original);
      assert(assets[0].nodes.includes(asset.nodeId));
      assert((mask & 1) || !(await readFile(archive)).includes(Buffer.from(content)));
    }
    assert.equal((await view()).revision, before.revision + 1);
    console.log('Verified sources', mask, entries.length);
  }
  const last = await view();
  await page.waitForTimeout(2100);
  assert.equal((await view()).revision, last.revision);
  const restore = async mask => {
    await choose({ 'Open a Documentation revision': archives.get(mask), 'Choose a parent folder for the restored project': run });
    await chromeCommand(page, 'File', 'Restore Documentation Revision…');
    await expect.poll(async () => (await view()).space.projectId, { timeout: 15_000 }).not.toBe(projectId);
    await expect(button('Import files')).toBeEnabled();
    const restored = await view();
    assert.equal(restored.space.nodes.length, snapshots.get(mask).nodes.length);
    assert.deepEqual(restored.space.links, snapshots.get(mask).links);
    assert.deepEqual(restored.space.groups, snapshots.get(mask).groups);
    const node = restored.space.nodes.find(item => item.id === target);
    const payload = JSON.parse(node.content.payload);
    assert.equal(payload.config.revisionSources, mask);
    assert.equal(payload.archive, undefined);
    assert.deepEqual(payload.output, []);
    return restored;
  };
  await chromeCommand(page, 'File', 'Close All Projects');
  await expect(button('Open project')).toBeEnabled();
  const automatic = await restore(3);
  assert.equal(automatic.missingAssets, undefined);
  const text = await call('previewAsset', { projectId: automatic.space.projectId, nodeId: asset.nodeId, versionId: asset.asset.versionId });
  assert.equal(text.text, content);
  await chromeCommand(page, 'File', 'Close All Projects');
  await rename(original, relocated);
  await writeFile(original, 'X'.repeat(content.length));
  await rename(path.join(project, 'assets'), path.join(run, 'Original materials'));
  await choose({ 'Open a Documentation revision': archives.get(6), 'Choose a parent folder for the restored project': run });
  await chromeCommand(page, 'File', 'Restore Documentation Revision…');
  await expect(button('Import files')).toBeEnabled();
  const missing = await view();
  assert.equal(missing.missingAssets.length, 1);
  await expect(card(asset.nodeId).locator('[data-missing-assets]')).toBeVisible();
  const incomplete = await page.evaluate(input => window.forge.project.archive(input),
    { projectId: missing.space.projectId, baseRevision: missing.revision });
  assert.equal(incomplete.error.code, 'DOCUMENTATION_ASSETS_MISSING');
  await choose({ default: original });
  await button('Locate missing files…').click();
  await expect(page.locator('.operation-notice[data-action="Locate missing files"][data-outcome="failed"]')).toBeVisible();
  assert.equal((await view()).missingAssets.length, 1);
  await choose({ default: relocated });
  await button('Locate missing files…').click();
  await expect(card(asset.nodeId).locator('[data-missing-assets]')).toHaveCount(0);
  assert.equal((await view()).missingAssets, undefined);
  const full = await call('archive', { projectId: missing.space.projectId, baseRevision: missing.revision });
  const restoredFolder = (await readdir(run)).find(name => name.includes(' restored ') && existsSync(path.join(run, name, full)));
  const fullArchive = path.join(run, restoredFolder, full);
  const member = tar('-tf', fullArchive).split(/\r?\n/).find(name => name.startsWith('assets/') && !name.endsWith('/'));
  assert.equal(tar('-xOf', fullArchive, member), content);
  await chromeCommand(page, 'File', 'Close All Projects');
  await choose({ 'Open a Documentation revision': archives.get(7), 'Choose a parent folder for the restored project': run });
  await chromeCommand(page, 'File', 'Restore Documentation Revision…');
  await expect(button('Import files')).toBeEnabled();
  assert.equal((await view()).missingAssets, undefined);
  await chromeCommand(page, 'File', 'Close All Projects');
  await expect(button('Open project')).toBeEnabled();
  await choose({ 'Open a Documentation revision': archives.get(6), 'Choose a parent folder for the restored project': run });
  await chromeCommand(page, 'File', 'Restore Documentation Revision…');
  await expect(card(asset.nodeId).locator('[data-missing-assets]')).toBeVisible();
  const folder = path.join(run, 'moved', 'nested');
  await mkdir(folder, { recursive: true });
  await rename(relocated, path.join(folder, 'recovered.txt'));
  await choose({ default: path.join(run, 'moved') });
  const folderReply = await page.evaluate(id => window.forge.project.relinkDocumentation(id, true), (await view()).space.projectId);
  assert.equal(folderReply.value?.count, 1, JSON.stringify(folderReply));
  assert.equal((await view()).missingAssets, undefined);
  const events = async () => (await call('logsPage', { before: null, query: 'component:documentation' })).rows;
  await expect.poll(async () => (await events()).filter(row => row.summary === 'Create Documentation revision').length).toBe(7);
  const rows = await events();
  assert(rows.some(row => row.summary === 'Save revision sources: .docs, .forge, .history' && row.outcome === 'success'));
  assert(rows.some(row => row.summary === 'Restore Documentation revision' && row.outcome === 'warning'));
  assert(rows.some(row => row.summary === 'Reconnect Documentation assets' && row.outcome === 'success'));
  assert(!JSON.stringify(rows).includes(original));
  console.log('PASS: seven source combinations, original paths, changed bytes, missing assets, manual relink, .docs fallback and no recursion.');
} finally {
  await app.close();
}
