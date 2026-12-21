import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rename, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, expectNoticeDetail, openSettings, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'live-imports-'));
const profile = path.join(run, 'Profile');
const title = 'Live imports';
const project = path.join(run, title);
const outside = path.join(run, 'Originals');
await mkdir(outside);
const external = path.join(outside, 'example1.png');
const local = path.join(project, 'example1.png');
const text = path.join(outside, 'batch.txt');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const button = (area, name) => area.getByRole('button', { name, exact: true });

async function launch() {
  const app = await _electron.launch({ executablePath: electron, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile } });
  await app.firstWindow();
  await app.evaluate(({ dialog, BrowserWindow }, paths) => {
    BrowserWindow.getAllWindows()[0].show();
    globalThis.importFiles = [paths.external, paths.local, paths.text];
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: options.title === 'Choose where to create the project folder' ? [paths.run]
        : options.title === 'Open a Forge project archive' ? [globalThis.archivePath]
        : options.title === 'Choose a parent folder for the restored project' ? [paths.run]
        : globalThis.importFiles,
    });
  }, { run, external, local, text });
  return app;
}

let app = await launch();
let page = await app.firstWindow();
const call = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
async function value(method, input) {
  const reply = await call(method, input);
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}
const view = () => value('view');
const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
async function replace(file, bytes) {
  const temporary = file + '.new';
  await writeFile(temporary, bytes);
  await rename(temporary, file);
}

try {
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(title);
  await button(page, 'Create project').click();
  await expect(button(page, 'Import files')).toBeEnabled();
  const images = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 25;
    canvas.height = 17;
    const context = canvas.getContext('2d');
    return ['#e62a34', '#405be3', '#48bc64', '#eba846'].map(color => {
      context.fillStyle = color;
      context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL().split(',')[1];
    });
  });
  const [red, blue, green, amber] = images.map(data => Buffer.from(data, 'base64'));
  await Promise.all([writeFile(external, red), writeFile(local, blue), writeFile(text, 'before\n')]);
  await button(page, 'Import files').click();
  await expectNoticeDetail(page, 'Import', 'success', 'Imported 3 of 3 files');
  const original = (await view()).space;
  const externalId = original.nodes.find(node => node.content.asset?.sha256 === sha(red)).id;
  const localId = original.nodes.find(node => node.content.asset?.sha256 === sha(blue)).id;
  const textId = original.nodes.find(node => node.content.asset?.name === 'batch.txt').id;
  const revisionAsset = async id => (await view()).space.nodes.find(node => node.id === id).content.asset;
  const oldExternal = await revisionAsset(externalId);
  const oldLocal = await revisionAsset(localId);
  await chromeCommand(page, 'New node', 'Schematic');
  await chromeCommand(page, 'New node', 'Directory');
  await chromeCommand(page, 'New node', 'Metadata Inspection');
  const current = await view();
  const scheme = current.space.nodes.find(node => node.content.typeId === 'forge.scheme').id;
  const directory = current.space.nodes.find(node => node.content.typeId === 'forge.directory').id;
  const metadata = current.space.nodes.find(node => node.content.typeId === 'forge.metadata').id;
  await button(page, 'Fit all').click();
  await openSpaceNode(page, card(scheme));
  await app.evaluate((_, file) => { globalThis.importFiles = [file]; }, external);
  await button(page, 'Import files').click();
  await expectNoticeDetail(page, 'Import', 'success', 'Imported 1 of 1 files');
  await button(page, 'Back').click();
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await links.getByLabel('Source port').selectOption(directory + ':files');
  await links.getByLabel('Target port').selectOption(metadata + ':files');
  await button(links, 'Connect').click();
  const directoryLink = async () => (await view()).space.links.find(link => link.source.nodeId === directory);
  await expect.poll(async () => Boolean(await directoryLink())).toBe(true);
  await button(links, 'Close links').click();
  const selection = { projectId: original.projectId, targetId: metadata };
  const outputs = { ...selection, linkId: (await directoryLink()).id, offset: 0, limit: 25 };
  const beforeDirectory = await value('linkedAssets', outputs);
  assert.ok(beforeDirectory.items.some(item => item.name === 'example1.png'));
  const externalPreview = card(externalId).locator('.asset-card-preview');
  const localPreview = card(localId).locator('.asset-card-preview');
  await expect(externalPreview).toBeVisible();
  await expect(localPreview).toBeVisible();
  const beforeExternalPreview = await externalPreview.getAttribute('src');
  const beforeLocalPreview = await localPreview.getAttribute('src');
  await chromeCommand(page, 'New node', 'Metadata Inspection');
  const direct = (await view()).space.nodes.find(node => node.content.typeId === 'forge.metadata' && node.id !== metadata).id;
  const directSelection = { ...selection, targetId: direct };
  await chromeCommand(page, 'View', 'Data Links…');
  await links.getByLabel('Source port').selectOption(externalId + ':file');
  await links.getByLabel('Target port').selectOption(direct + ':files');
  await button(links, 'Connect').click();
  await expect.poll(async () => (await view()).space.links.some(link => link.target.nodeId === direct)).toBe(true);
  await button(links, 'Close links').click();
  const metadataSha = async input => {
    const status = (await call('metadataStatus', input)).value;
    if (status?.state !== 'current') return;
    const result = await value('metadataFiles', { ...input, resultId: status.latest.id, offset: 0, limit: 25 });
    return result.files.find(file => file.asset.name === 'example1.png')?.asset.sha256;
  };
  await expect.poll(() => metadataSha(directSelection), { timeout: 20_000 }).toBe(sha(red));

  await openSettings(page, 'Workspace');
  const autoRefresh = page.getByRole('switch', { name: 'Auto-refresh imported files', exact: true });
  await expect(autoRefresh).toBeChecked();
  await autoRefresh.hover();
  await expect(page.getByRole('tooltip')).toContainText('Space and Schematic file cards');
  await autoRefresh.uncheck();
  await expect.poll(async () => (await value('readSettings')).preferences.desktop.refreshImportedFiles).toBe(false);
  await button(page, 'Section guide').click();
  await expect(page.getByRole('heading', { name: 'Workspace preferences', exact: true })).toBeVisible();
  await expect(page.getByRole('term').filter({ hasText: 'Auto-refresh imported files' })).toBeVisible();
  await button(page, 'Open this section in Settings').click();
  await expect(autoRefresh).not.toBeChecked();
  await replace(external, Buffer.from('invalid PNG'));
  await replace(local, amber);
  await expect.poll(async () => (await value('linkedAssets', outputs)).sourceRevision).not.toBe(beforeDirectory.sourceRevision);
  await new Promise(resolve => setTimeout(resolve, 3800));
  assert.equal((await revisionAsset(externalId)).sha256, sha(red));
  assert.equal((await revisionAsset(localId)).sha256, sha(blue));
  await autoRefresh.check();
  await expect(autoRefresh).toBeEnabled();
  await chromeCommand(page, 'File', 'Logs');
  const warning = page.getByRole('button', { name: 'Refresh imported files IMPORTED_REFRESH_REJECTED' });
  await expect(warning).toBeVisible({ timeout: 15_000 });
  await warning.click();
  await expect(page.getByRole('complementary', { name: 'Event details', exact: true })).toContainText('Warning');
  const settingsEvents = await value('logsPage', { before: null, query: 'imported file auto-refresh' });
  assert.deepEqual(settingsEvents.rows.map(row => row.summary), [
    'Enable imported file auto-refresh', 'Disable imported file auto-refresh',
  ]);
  const refreshRows = () => value('logsPage', { before: null, query: 'Refresh imported files' });
  const failures = async () => (await refreshRows()).rows.filter(row => row.error?.code === 'IMPORTED_REFRESH_REJECTED');
  assert.equal((await failures()).length, 1);
  assert.ok(!JSON.stringify(await refreshRows()).includes('example1.png'));
  assert.equal((await revisionAsset(externalId)).sha256, sha(red));
  await button(page, 'Back').click();
  await expect(page.getByRole('complementary', { name: 'Event details', exact: true })).toHaveCount(0);
  await chromeCommand(page, 'View', 'Space');
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();

  await Promise.all([replace(external, green), replace(local, amber)]);
  const beforeText = await stat(text);
  await writeFile(text, 'after!\n');
  await utimes(text, beforeText.atime, beforeText.mtime);
  await expect.poll(async () => (await revisionAsset(externalId)).sha256, { timeout: 18_000 }).toBe(sha(green));
  await expect.poll(async () => (await revisionAsset(localId)).sha256, { timeout: 18_000 }).toBe(sha(amber));
  await expect(externalPreview).not.toHaveAttribute('src', beforeExternalPreview);
  await expect(localPreview).not.toHaveAttribute('src', beforeLocalPreview);
  await expect(card(textId).getByText('after!', { exact: false })).toBeVisible();
  assert.equal((await revisionAsset(localId)).assetId, oldLocal.assetId);
  assert.equal((await revisionAsset(externalId)).assetId, oldExternal.assetId);
  const schemeAssets = async () => JSON.parse((await view()).space.nodes.find(node => node.id === scheme).content.payload).elements;
  assert.equal((await schemeAssets()).find(item => item.asset).asset.versionId, (await revisionAsset(externalId)).versionId);
  assert.ok((await readdir(path.join(project, 'assets'))).length === 4, 'Only two external originals and their changed versions occupy managed storage');
  await expect.poll(async () => (await value('linkedAssets', outputs)).sourceRevision).not.toBe(beforeDirectory.sourceRevision);
  await expect.poll(() => metadataSha(selection), { timeout: 20_000 }).toBe(sha(amber));
  await expect.poll(() => metadataSha(directSelection), { timeout: 20_000 }).toBe(sha(green));
  await expect.poll(async () => (await refreshRows()).rows.some(row => row.severity === 'info' && row.details.completed > 0)).toBe(true);
  assert.equal((await failures()).length, 1);

  await app.close();
  await replace(external, blue);
  app = await launch();
  page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await button(page.getByRole('region', { name: 'Recent projects' }), title).click();
  await expect.poll(async () => (await revisionAsset(externalId)).sha256, { timeout: 18_000 }).toBe(sha(blue));
  const saved = await view();
  const archived = await value('archive', { projectId: original.projectId, baseRevision: saved.revision });
  await app.evaluate((_, file) => { globalThis.archivePath = file; }, path.join(project, '.archive', path.basename(archived)));
  const restored = await value('restoreArchive');
  assert.equal(restored.space.nodes.find(node => node.id === localId).content.asset.sha256, sha(amber));
  assert.equal(restored.space.nodes.find(node => node.id === externalId).content.asset.sha256, sha(blue));
  console.log('Live imports, Workspace preference and help, source refresh diagnostics, Directory metadata, reopening and archive restore PASS. Evidence: ' + run);
} finally {
  await app.close();
}
