import { chromeCommand, operationNotice, expectNoticeDetail, openSpaceNode, zoomDocument } from './chrome-command.mjs';
import { formattedDocx, onePagePdf, worksheetWorkbook } from './document-fixtures.mjs';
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
  await chromeCommand(page, 'File', 'Revert to Saved Project…');

  const book = path.join(inputs, 'table-viewer.xlsx');
  const csv = path.join(inputs, 'table-viewer.csv');
  const tsv = path.join(inputs, 'table-viewer.tsv');
  const wordFile = path.join(inputs, 'formatted-viewer.docx');
  const pdfFile = path.join(inputs, 'zoom-viewer.pdf');
  const wordBytes = formattedDocx();
  const long = 'A full worksheet cell '.repeat(16).trim();
  await Promise.all([
    writeFile(book, worksheetWorkbook([
      { name: 'Summary', rows: [[1, { A: long }], [12, { F: 'Twelfth row, sixth column' }], [1501, { Z: 'Far coordinate' }]] },
      { name: 'Empty', rows: [] },
      { name: 'Details', rows: [[1, { A: 'Third worksheet', B: { formula: '2+2' } }]] },
    ])),
    writeFile(csv, Array.from({ length: 1050 }, (_, row) => (row + 1) + ',' + (row === 1046 ? '"Quoted, value"' : 'Item')).join('\r\n')),
    writeFile(tsv, 'Key\tValue\tExtra\n1\t"Line one\nLine two"\tLast column'),
  ]);
  await writeFile(wordFile, wordBytes);
  await writeFile(pdfFile, onePagePdf('Zoom reference', { width: 400, height: 600 }));
  await pick(app, [book, csv, tsv, wordFile, pdfFile]);
  await page.getByRole('button', { name: 'Import files', exact: true }).click();
  await expectNoticeDetail(page, 'Import', 'success', 'Imported 5 of 5 files');
  const beforeViewing = await state();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const openFile = async name => {
    const entry = beforeViewing.space.nodes.find(item => item.content.asset?.name === name);
    assert.ok(entry);
    await openSpaceNode(page, node(entry.id));
    return viewer(name);
  };
  const workbook = await openFile('table-viewer.xlsx');
  await expect(workbook.getByRole('cell', { name: long, exact: true })).toBeVisible();
  await expect(workbook.getByRole('cell', { name: 'Twelfth row, sixth column', exact: true })).toHaveCount(1);
  await workbook.getByRole('cell', { name: long, exact: true }).dblclick();
  const cellDetail = workbook.getByRole('dialog', { name: 'A1', exact: true });
  await expect(cellDetail.getByText(long, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cellDetail).toHaveCount(0);
  await expect(workbook.getByRole('spinbutton')).toHaveCount(0);
  const workbookScroll = workbook.getByLabel('Table data');
  await workbookScroll.evaluate(element => element.scrollTo(element.scrollWidth, element.scrollHeight));
  await expect(workbook.getByRole('cell', { name: 'Far coordinate', exact: true })).toBeInViewport();
  await expect(workbook.getByRole('columnheader', { name: 'Z', exact: true })).toBeInViewport();
  await expect(workbook.getByRole('rowheader', { name: '1501', exact: true })).toBeInViewport();
  const position = await workbookScroll.evaluate(element => [element.scrollLeft, element.scrollTop]);
  assert(position.every(offset => offset > 0));
  const tabs = workbook.getByRole('combobox', { name: 'Sheet' });
  await expect(tabs.getByRole('option')).toHaveText(['Summary', 'Empty', 'Details']);
  await tabs.selectOption({ label: 'Empty' });
  await expect(workbook.getByText('This sheet is empty.')).toBeVisible();
  await tabs.selectOption({ label: 'Details' });
  await expect(workbook.getByRole('cell', { name: 'Third worksheet', exact: true })).toBeVisible();
  await expect(workbook.getByRole('cell', { name: '=2+2', exact: true })).toBeVisible();
  await expect(workbook.getByRole('textbox')).toHaveCount(0);
  await close('table-viewer.xlsx');

  const csvViewer = await openFile('table-viewer.csv');
  const csvScroll = csvViewer.getByLabel('Table data');
  await csvScroll.hover();
  await page.mouse.wheel(0, 1900);
  await expect(csvViewer.getByRole('cell', { name: '64', exact: true })).toBeInViewport();
  await expect(csvViewer.getByRole('cell', { name: '65', exact: true })).toBeInViewport();
  await csvScroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(csvViewer.getByRole('cell', { name: 'Quoted, value', exact: true })).toBeInViewport();
  assert(await csvViewer.getByRole('row').count() < 100);
  await csvScroll.evaluate(element => { element.scrollTop = 0; });
  await expect(csvViewer.getByRole('cell', { name: '1', exact: true })).toBeInViewport();
  await close('table-viewer.csv');
  const tsvViewer = await openFile('table-viewer.tsv');
  await expect(tsvViewer.getByRole('cell', { name: 'Line one Line two', exact: true })).toBeVisible();
  await expect(tsvViewer.getByRole('cell', { name: 'Last column', exact: true })).toBeVisible();
  await close('table-viewer.tsv');

  const word = await openFile('formatted-viewer.docx');
  const document = word.getByRole('region', { name: 'Word document', exact: true });
  const pages = document.locator('.docx-page');
  const heading = pages.first().getByText('Formatted heading', { exact: true });
  const body = pages.first().getByText('First page body', { exact: true });
  await expect(heading).toBeVisible({ timeout: 20_000 });
  const headingRun = heading.locator('.layout-run-text').first();
  const bodyRun = body.locator('.layout-run-text').first();
  await expect(headingRun).toHaveCSS('font-family', /Courier New/);
  await expect(headingRun).toHaveCSS('font-weight', '700');
  await expect(headingRun).toHaveCSS('font-size', '32px');
  await expect(headingRun).toHaveCSS('color', 'rgb(29, 78, 137)');
  await expect(bodyRun).toHaveCSS('font-family', /^Arial/);
  await expect(bodyRun).toHaveCSS('font-style', 'italic');
  const pageBox = await pages.first().boundingBox();
  const headingBox = await heading.boundingBox();
  const bodyBox = await body.boundingBox();
  const scale = pageBox.width / 816;
  assert(Math.abs((bodyBox.x - pageBox.x) / scale - 120) < 3, 'Word page keeps its left margin');
  assert(Math.abs((headingBox.x - bodyBox.x) / scale - 48) < 3, 'Word paragraph keeps its indent');
  await expect(word.locator('pre, .docx-nav__toggle, .docx-editor__toolbar')).toHaveCount(0);
  await heading.click();
  await page.keyboard.insertText('Unexpected edit');
  await expect(document.getByText('Unexpected edit', { exact: false })).toHaveCount(0);
  const scroll = document.locator('.docx-editor__scroll-container');
  await expect(scroll).toHaveCSS('scrollbar-width', 'none');
  await zoomDocument(page, scroll, -120);
  await expect.poll(async () => (await pages.first().boundingBox()).width).toBeGreaterThan(pageBox.width * 1.2);
  await zoomDocument(page, scroll, 120);
  await expect.poll(async () => (await pages.first().boundingBox()).width / pageBox.width).toBeCloseTo(1, 2);
  await expect(pages).toHaveCount(2);
  await pages.nth(1).evaluate(element => element.scrollIntoView({ block: 'start' }));
  await expect(pages.nth(1).getByText('Second page heading', { exact: true })).toBeInViewport();
  await expect(pages.nth(1).getByText('Second page table cell', { exact: true })).toBeInViewport();
  await close('formatted-viewer.docx');
  assert.deepEqual(await readFile(wordFile), wordBytes);

  const pdf = await openFile('zoom-viewer.pdf');
  const pdfScroll = pdf.locator('.file-viewer-pdf-scroll');
  const pdfPage = pdf.locator('canvas[aria-label="Page 1"]');
  await expect.poll(() => pdfPage.evaluate(canvas => canvas.width)).toBeGreaterThan(300);
  const initialPdfWidth = (await pdfPage.boundingBox()).width;
  const initialBitmapWidth = await pdfPage.evaluate(canvas => canvas.width);
  await zoomDocument(page, pdfScroll, -120);
  await expect.poll(async () => (await pdfPage.boundingBox()).width).toBeGreaterThan(initialPdfWidth * 1.2);
  await expect.poll(() => pdfPage.evaluate(canvas => canvas.width)).toBeGreaterThan(initialBitmapWidth);
  await pdfScroll.hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(() => pdfScroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(async () => (await pdfPage.boundingBox()).width).toBeGreaterThan(initialPdfWidth * 1.2);
  await pdfScroll.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect.poll(() => pdfScroll.evaluate(element => element.scrollTop)).toBe(0);
  await expect.poll(async () => (await pdfPage.boundingBox()).width / initialPdfWidth).toBeCloseTo(1, 2);
  await close('zoom-viewer.pdf');
  assert.equal((await state()).revision, beforeViewing.revision);
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    platform: process.platform, pickerCancellation: true, perFileBatchResults: true,
    singleRevisionForAcceptedFiles: 1, originalsPreserved: true, duplicateNameSeparateIds: true,
    readOnlyUtf8Viewer: true, assetNodesAfterRestart: 2, trustedChromiumFileDrop: true,
    fitWithoutCropping: true, saveDialogCancellation: true, downloadMatchesOriginal: true,
    existingDestinationPreserved: true, sameLengthCorruptionRejectedInPreviewAndDownload: true,
    noStagedExportAfterRejection: true, verifiedReadsDoNotChangeRevision: true,
    replacementKeepsCardAndAssetId: true, undoRestoresOriginalVersionAndPreview: true,
    busyDatabaseDoesNotCommitText: true, textSavePreservesBomAndCrlf: true,
    continuousTableScrolling: true, tableRowAndColumnHeadersStayVisible: true, tableCellsCanBeReadInFull: true,
  }, null, 2) + '\n');
  console.log('Asset import, read-only viewer, download and version APIs PASS. Evidence: ' + run);
} finally {
  await app.close();
}
