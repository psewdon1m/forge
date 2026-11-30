import { chromeCommand, operationNotice, expectNoticeDetail } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'import-'));
const project = path.join(run, 'Asset fixture');
const inputs = path.join(run, 'Inputs');
await mkdir(inputs);
const first = path.join(inputs, 'first');
const second = path.join(inputs, 'second');
await Promise.all([mkdir(first), mkdir(second)]);
const a = path.join(first, 'requirements.txt');
const b = path.join(second, 'requirements.txt');
const invalid = path.join(inputs, 'invalid.png');
const dropped = path.join(inputs, 'dropped.md');
const image = path.join(root, 'tests', 'fixtures', 'forge-test-grid.png');
const originalMarkdown = '\uFEFF# Dropped fixture\r\n';
await Promise.all([writeFile(a, 'Привет\n'), writeFile(b, 'Different bytes\n'), writeFile(invalid, 'not an image'), writeFile(dropped, originalMarkdown)]);

async function pick(app, filePaths) {
  await app.evaluate(({ dialog }, data) => {
    dialog.showOpenDialog = async (_window, options) => {
      if (options?.properties?.includes('openDirectory')) return { canceled: false, filePaths: [options.title === 'Choose where to create the project folder' ? data.parent : data.project] };
      return { canceled: !data.filePaths.length, filePaths: data.filePaths };
    };
  }, { project, parent: run, filePaths });
}

async function launch() {
  return _electron.launch({
    executablePath,
    args: [root],
    env: {
      ...process.env, FORGE_QUALIFICATION: '1',
      FORGE_QUALIFICATION_DATA: path.join(run, 'browser'),
    },
  });
}

async function chooseDownload(app, filePath) {
  await app.evaluate(({ dialog }, destination) => {
    dialog.showSaveDialog = async (_window, options) => {
      if (options.title !== 'Download original file' || !options.defaultPath || !options.filters?.length) {
        throw new Error('Unexpected save dialog');
      }
      return { canceled: destination === null, filePath: destination ?? '' };
    };
  }, filePath);
}

let app = await launch();
try {
  await pick(app, []);
  let page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Asset fixture');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Asset fixture' })).toBeVisible();
  const importButton = page.getByRole('button', { name: 'Import files', exact: true });
  await importButton.click();
  await expect(importButton).toBeEnabled();
  await expect(operationNotice(page, 'Import', 'success')).toHaveCount(0);
  assert.equal((await page.evaluate(() => window.forge.project.view())).value.revision, 0);

  await pick(app, [a, invalid, b]);
  await importButton.click();
  await expectNoticeDetail(page, 'Import', 'partial', 'Imported 2 of 3 files.');
  const report = operationNotice(page, 'Import', 'partial');
  await expect(report).toHaveText('Import error');
  assert.equal(await report.locator('strong').evaluate(result => getComputedStyle(result).color), 'rgb(166, 29, 36)');
  await expectNoticeDetail(page, 'Import', 'partial', 'Image data does not match the extension');
  assert.equal((await report.getAttribute('title')).match(/requirements\.txt: Imported/g)?.length, 2);
  const beforeRestart = await page.evaluate(() => window.forge.project.view());
  assert.equal(beforeRestart.value.revision, 1);
  const assets = beforeRestart.value.space.nodes.map(node => node.content.asset);
  assert.equal(assets.length, 2);
  assert.notEqual(assets[0].assetId, assets[1].assetId);
  for (const [index, input] of [a, b].entries()) {
    const bytes = await readFile(input);
    assert.equal(assets[index].sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual(await readFile(path.join(project, 'assets', 'asset-' + assets[index].versionId + '.txt')), bytes);
  }
  assert.deepEqual(await readdir(path.join(project, '.forge', 'staging')), []);
  const originalId = beforeRestart.value.space.nodes[0].id;
  const projectId = beforeRestart.value.space.projectId;
  const state = () => page.evaluate(() => window.forge.project.view()).then(reply => reply.value);
  const node = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const viewer = name => page.getByRole('dialog', { name, exact: true });
  const close = async name => {
    await page.keyboard.press('Escape');
    await expect(viewer(name)).toHaveCount(0);
  };
  const select = (nodeId, versionId) => ({ projectId, nodeId, versionId });
  const call = (name, input) => page.evaluate(([name, input]) => window.forge.project[name](input), [name, input]);
  const write = async (name, selection, more) => call(name, {
    ...selection, ...more, operationId: crypto.randomUUID(), baseRevision: (await state()).revision,
  });
  const original = select(originalId, assets[0].versionId);

  await node(originalId).dblclick();
  await expect(viewer('requirements.txt').getByText('Привет')).toBeVisible();
  await expect(viewer('requirements.txt').getByRole('textbox')).toHaveCount(0);
  await close('requirements.txt');
  await chooseDownload(app, null);
  assert.equal((await call('downloadAsset', original)).value, false);
  const exported = path.join(run, 'download.txt');
  await chooseDownload(app, exported);
  assert.equal((await call('downloadAsset', original)).value, true);
  assert.deepEqual(await readFile(exported), await readFile(a));
  assert.match((await call('downloadAsset', original)).error.message, /exists/);
  assert.deepEqual(await readFile(exported), await readFile(a));
  assert.equal((await state()).revision, 1);
  await app.close();

  app = await launch();
  page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: 'Asset fixture' }).click();
  await expect(page.getByText('2 objects · 0 links')).toBeVisible();
  assert.deepEqual((await state()).space, beforeRestart.value.space);
  const cdp = await page.context().newCDPSession(page);
  try {
    const data = { items: [], files: [dropped, image], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, x: 550, y: 320, data });
    }
    await expect(operationNotice(page, 'Import', 'success')).toBeVisible();
    const droppedState = await state();
    assert.equal(droppedState.revision, 2);
    assert.equal(droppedState.space.nodes.find(node => node.label === 'dropped.md').content.asset.format, 'md');
    const imageCard = droppedState.space.nodes.find(node => node.content.asset.format === 'png');
    await page.getByRole('button', { name: 'Fit all', exact: true }).click();
    await node(imageCard.id).dblclick();
    await expect(viewer(imageCard.label).getByRole('img')).toHaveCSS('object-fit', 'contain');
    await close(imageCard.label);
  } finally {
    await cdp.detach();
  }

  const originalBlob = path.join(project, 'assets', 'asset-' + assets[0].versionId + '.txt');
  const replacementFile = path.join(inputs, 'updated.txt');
  await writeFile(replacementFile, 'Revised requirements\n');
  await pick(app, []);
  assert.equal((await write('replaceAsset', original)).value, null);
  await pick(app, [image]);
  assert.match((await write('replaceAsset', original)).error.message, /original format/);
  assert.equal((await state()).revision, 2);
  await pick(app, [replacementFile]);
  assert.equal((await write('replaceAsset', original)).value.revision, 3);
  const replaced = await state();
  const updated = replaced.space.nodes.find(node => node.id === originalId);
  assert.equal(updated.content.asset.assetId, assets[0].assetId);
  assert.notEqual(updated.content.asset.versionId, assets[0].versionId);
  assert.deepEqual(await readFile(originalBlob), await readFile(a));
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(node(originalId).getByText('requirements.txt')).toBeVisible();
  const restored = await state();
  assert.equal(restored.revision, 4);
  assert.deepEqual(restored.space.nodes[0].content.asset, assets[0]);
  await node(originalId).dblclick();
  await expect(viewer('requirements.txt').getByText('Привет')).toBeVisible();
  await close('requirements.txt');

  const changed = await readFile(originalBlob);
  changed[changed.length - 1] = 0x20;
  await writeFile(originalBlob, changed);
  await node(originalId).dblclick();
  await expect(viewer('requirements.txt').getByRole('alert')).toHaveText('The stored file failed its integrity check');
  await close('requirements.txt');
  const rejected = path.join(run, 'rejected.txt');
  await chooseDownload(app, rejected);
  assert.equal((await call('downloadAsset', original)).ok, false);
  await assert.rejects(readFile(rejected), error => error.code === 'ENOENT');
  assert.equal((await readdir(run)).filter(name => name.startsWith('.forge-export-')).length, 0);

  const markdown = restored.space.nodes.find(node => node.label === 'dropped.md');
  const markdownSelection = select(markdown.id, markdown.content.asset.versionId);
  assert.equal((await write('editTextAsset', markdownSelection, { text: '𐍈'.repeat(65_537) })).ok, false);
  const newText = '# Привет 𐍈\nSecond line\n';
  const encodedText = '\uFEFF' + newText.replaceAll('\n', '\r\n');
  const writer = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
  try {
    writer.exec('BEGIN IMMEDIATE');
    assert.equal((await write('editTextAsset', markdownSelection, { text: encodedText })).ok, false);
    assert.equal((await state()).revision, 4);
  } finally {
    writer.close();
  }
  assert.equal((await write('editTextAsset', markdownSelection, { text: encodedText })).value.revision, 5);
  const afterEdit = await state();
  const editedMarkdown = afterEdit.space.nodes.find(node => node.id === markdown.id).content.asset;
  assert.equal(editedMarkdown.assetId, markdown.content.asset.assetId);
  assert.notEqual(editedMarkdown.versionId, markdown.content.asset.versionId);
  const managedFile = asset => path.join(project, 'assets', 'asset-' + asset.versionId + '.md');
  assert.equal(await readFile(managedFile(editedMarkdown), 'utf8'), encodedText);
  assert.equal(await readFile(managedFile(markdown.content.asset), 'utf8'), originalMarkdown);
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    platform: process.platform, pickerCancellation: true, perFileBatchResults: true,
    singleRevisionForAcceptedFiles: 1, originalsPreserved: true, duplicateNameSeparateIds: true,
    readOnlyUtf8Viewer: true, assetNodesAfterRestart: 2, trustedChromiumFileDrop: true,
    fitWithoutCropping: true, saveDialogCancellation: true, downloadMatchesOriginal: true,
    existingDestinationPreserved: true, sameLengthCorruptionRejectedInPreviewAndDownload: true,
    noStagedExportAfterRejection: true, verifiedReadsDoNotChangeRevision: true,
    replacementKeepsCardAndAssetId: true, undoRestoresOriginalVersionAndPreview: true,
    busyDatabaseDoesNotCommitText: true, textSavePreservesBomAndCrlf: true,
  }, null, 2) + '\n');
  console.log('Asset import, read-only viewer, download and version APIs PASS. Evidence: ' + run);
} finally {
  await app.close();
}
