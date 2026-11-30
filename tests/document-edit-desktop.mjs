import { chromeCommand, operationNotice } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { onePagePdf, oneParagraphDocx } from './document-fixtures.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'document-edit-'));
const directory = path.join(run, 'Document edit fixture');
const profile = path.join(run, 'Profile');
const pdf = path.join(run, 'Example.pdf');
const docx = path.join(run, 'Example.docx');
const alternative = path.join(run, 'Replacement.docx');
const pdfOriginal = onePagePdf('Original PDF');
const pdfEdited = onePagePdf('Edited PDF');
const docxOriginal = oneParagraphDocx('Original DOCX');
const docxEdited = oneParagraphDocx('Edited DOCX');
await Promise.all([writeFile(pdf, pdfOriginal), writeFile(docx, docxOriginal), writeFile(alternative, oneParagraphDocx('A separate replacement'))]);

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile },
  });
  await app.evaluate(({ dialog, shell }, data) => {
    const state = { confirmation: 0, chooser: { outcome: 'canceled' }, selections: [], confirmations: [], folders: [] };
    globalThis.editFixture = state;
    globalThis.forgeQualification.chooseDocumentEditor = async file => {
      state.selections.push(file);
      if (state.deferChoice) {
        return new Promise(resolve => { state.finishChoice = () => resolve(state.chooser); });
      }
      return state.chooser;
    };
    dialog.showMessageBox = async (_owner, options) => {
      if (options.cancelId !== 0 || options.defaultId !== 0) throw new Error('Confirmation must default to Cancel');
      state.confirmations.push(options.message);
      return { response: state.confirmation, checkboxChecked: false };
    };
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false,
      filePaths: options.properties.includes('openDirectory') ? [data.parent]
        : options.properties.includes('multiSelections') ? data.inputs : [data.alternative],
    });
    shell.openPath = async location => {
      state.folders.push(location);
      return '';
    };
  }, { parent: run, inputs: [pdf, docx], alternative });
  return app;
}

async function enable(app, confirmation, chooser = 'chosen') {
  const selection = typeof chooser === 'string' ? { outcome: chooser } : chooser;
  await app.evaluate((_electron, data) => { Object.assign(globalThis.editFixture, data); }, { confirmation, chooser: selection });
}

async function openCard(page, id) {
  await page.locator('.react-flow__node[data-id="' + id + '"]').dblclick();
}

async function openEditDirectories() {
  return (await readdir(profile)).filter(name => name.startsWith('forge-edit-'));
}

const projectView = page => page.evaluate(() => window.forge.project.view()).then(result => result.value);
const originalPath = asset => path.join(directory, 'assets', 'asset-' + asset.versionId + '.' + asset.format);

let app = await launch();
try {
  let page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Document edit fixture');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Import files', exact: true }).click();
  await expect(operationNotice(page, 'Import', 'success')).toBeVisible();
  const baseline = await projectView(page);
  assert.equal(baseline.revision, 1);
  const pdfNode = baseline.space.nodes.find(node => node.content.asset.format === 'pdf');
  const docxNode = baseline.space.nodes.find(node => node.content.asset.format === 'docx');
  const pdfAsset = pdfNode.content.asset;
  const docxAsset = docxNode.content.asset;
  const call = async (name, nodeId) => {
    const view = await projectView(page);
    const asset = view.space.nodes.find(node => node.id === nodeId).content.asset;
    const input = { projectId: view.space.projectId, nodeId, versionId: asset.versionId,
      baseRevision: view.revision, operationId: randomUUID() };
    return page.evaluate(([name, input]) => window.forge.project[name](input), [name, input]);
  };
  const startEdit = () => call('openEditCopy', pdfNode.id);
  const importEdit = () => call('importEditCopy', pdfNode.id);
  const removeCopy = () => call('discardEditCopy', pdfNode.id);

  await openCard(page, pdfNode.id);
  const viewer = page.getByRole('dialog', { name: pdfAsset.name, exact: true });
  await expect(viewer.getByLabel('Page 1')).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Edit copy' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  assert.equal((await startEdit()).value, null);
  assert.equal(await app.evaluate(() => globalThis.editFixture.selections.length), 0);
  assert.deepEqual(await openEditDirectories(), []);
  await enable(app, 1, 'canceled');
  assert.equal((await startEdit()).value, null);
  assert.equal(await app.evaluate(() => globalThis.editFixture.selections.length), 1);
  assert.deepEqual(await openEditDirectories(), []);
  await enable(app, 1, { outcome: 'failed', windowsFailure: { operation: 'chooser', hresult: '0x80070005' } });
  assert.match((await startEdit()).error.message, /chooser returned 0x80070005/);
  assert.deepEqual(await openEditDirectories(), []);
  await enable(app, 1);
  await app.evaluate(() => { globalThis.editFixture.deferChoice = true; });
  const pending = startEdit();
  await expect.poll(() => app.evaluate(() => typeof globalThis.editFixture.finishChoice)).toBe('function');
  try {
    const viewport = { x: 42, y: -17, zoom: 1.2 };
    const updated = await page.evaluate(async ({ projectId, viewport, otherProjectId }) => {
      const api = window.forge.project;
      return {
        otherProject: await api.saveViewport({ projectId: otherProjectId, viewport }),
        close: await api.close(),
        currentProject: await api.saveViewport({ projectId, viewport }),
      };
    }, { projectId: baseline.space.projectId, viewport, otherProjectId: randomUUID() });
    assert.equal(updated.otherProject.error?.code, 'PROJECT_CHANGED');
    assert.equal(updated.close.error?.code, 'PROJECT_BUSY');
    assert.equal(updated.currentProject.ok, true, JSON.stringify(updated.currentProject));
    assert.deepEqual((await projectView(page)).viewport, viewport);
  } finally {
    await app.evaluate(() => {
      const state = globalThis.editFixture;
      state.finishChoice();
      delete state.finishChoice;
      state.deferChoice = false;
    });
  }
  assert.ok((await pending).value);
  const pdfCopy = await app.evaluate(() => globalThis.editFixture.selections.at(-1));
  assert.equal(path.basename(pdfCopy), 'document.pdf');
  assert.equal(path.dirname(path.dirname(pdfCopy)).toLowerCase(), profile.toLowerCase());
  assert.ok((await stat(pdfCopy)).mode & 0o200);
  assert.deepEqual(await readFile(pdfCopy), pdfOriginal);
  await enable(app, 1, { outcome: 'failed', windowsFailure: { operation: 'initialize', hresult: '0x80010106' } });
  const reopen = await startEdit();
  assert.match(reopen.error.message, /selection setup returned 0x80010106/);
  assert.match(reopen.error.message, /Open copy folder/);
  assert.deepEqual(await readFile(pdfCopy), pdfOriginal);

  await enable(app, 0);
  assert.equal((await importEdit()).value, null);
  await enable(app, 1);
  assert.match((await importEdit()).error.message, /unchanged/);
  await writeFile(pdfCopy, 'Invalid file contents');
  assert.match((await importEdit()).error.message, /Invalid PDF header/);
  assert.equal((await projectView(page)).revision, 1);
  await writeFile(pdfCopy, pdfEdited);

  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: 'Document edit fixture' }).click();
  await expect(page.getByRole('button', { name: 'Import files', exact: true })).toBeEnabled();
  const recovered = await call('documentEditState', pdfNode.id);
  assert.ok(recovered.value, JSON.stringify(recovered.error));
  await enable(app, 1);
  assert.equal((await importEdit()).value.revision, 2);
  const editedPdf = (await projectView(page)).space.nodes.find(node => node.id === pdfNode.id).content.asset;
  assert.equal(editedPdf.name, pdfAsset.name);
  assert.equal(editedPdf.assetId, pdfAsset.assetId);
  assert.notEqual(editedPdf.versionId, pdfAsset.versionId);
  assert.deepEqual(await readFile(originalPath(pdfAsset)), pdfOriginal);
  assert.deepEqual(await readFile(originalPath(editedPdf)), pdfEdited);
  assert.deepEqual(await readFile(pdfCopy), pdfEdited);
  await enable(app, 0);
  assert.equal((await removeCopy()).value, false);
  assert.deepEqual(await readFile(pdfCopy), pdfEdited);
  await enable(app, 1);
  assert.equal((await removeCopy()).value, true);
  assert.deepEqual(await openEditDirectories(), []);

  assert.ok((await call('openEditCopy', docxNode.id)).value);
  const docxCopy = await app.evaluate(() => globalThis.editFixture.selections.at(-1));
  assert.deepEqual(await readFile(docxCopy), docxOriginal);
  await writeFile(docxCopy, docxEdited);
  assert.equal((await call('replaceAsset', docxNode.id)).value.revision, 3);
  assert.equal((await call('importEditCopy', docxNode.id)).error.code, 'EDIT_COPY_STALE');
  assert.ok((await call('revealEditCopy', docxNode.id)).ok);
  assert.equal(await app.evaluate(() => globalThis.editFixture.folders.at(-1)), path.dirname(docxCopy));
  assert.deepEqual(await readFile(docxCopy), docxEdited);
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.react-flow__node[data-id="' + docxNode.id + '"]').getByText(docxAsset.name)).toBeVisible();
  assert.equal((await call('importEditCopy', docxNode.id)).value.revision, 5);
  const finished = await projectView(page);
  const editedDocx = finished.space.nodes.find(node => node.id === docxNode.id).content.asset;
  assert.equal(finished.revision, 5);
  assert.equal(editedDocx.assetId, docxAsset.assetId);
  assert.equal(editedDocx.name, docxAsset.name);
  assert.deepEqual(await readFile(originalPath(docxAsset)), docxOriginal);
  assert.deepEqual(await readFile(originalPath(editedDocx)), docxEdited);
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    platform: process.platform, editor: 'controlled fixture writing valid replacement documents',
    confirmsLaunchImportAndDiscard: true, canceledLaunchCreatesNoEdit: true, missingEditorFeedback: true,
    writableBytesMatchOriginal: true, draftRecoveredAfterAppRestart: true, unchangedAndInvalidRejected: true,
    savedPdfAndDocxVersionsKeepOriginalBytesAndIdentity: true, staleImportRejectedAndCopyRecoverable: true,
    undoRevivesMatchingEditSession: true, revision: finished.revision,
  }, null, 2) + '\n');
  console.log('PDF and DOCX edit-copy round trip PASS. Evidence: ' + run);
} finally {
  await app.close();
}
