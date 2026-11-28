import { chromeCommand } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'directory-ui-'));
const directory = path.join(run, 'Directory fixture');

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') },
  });
  await app.evaluate(({ dialog }, locations) => {
    globalThis.directoryFixture = { response: 0, confirmations: [] };
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project],
    });
    dialog.showMessageBox = async (_owner, info) => {
      if (info.defaultId !== 0 || info.cancelId !== 0 || info.buttons[0] !== 'Cancel') {
        throw new Error('Directory delete must default to cancellation');
      }
      globalThis.directoryFixture.confirmations.push(info.message);
      return { response: globalThis.directoryFixture.response };
    };
  }, { parent: run, project: directory });
  return app;
}

let app = await launch();
try {
  let page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Directory fixture');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Directory fixture' })).toBeVisible();
  await writeFile(path.join(directory, 'draft.txt'), 'Original sample');
  await mkdir(path.join(directory, 'Scenes', 'Nested'), { recursive: true });
  await writeFile(path.join(directory, 'Scenes', 'Nested', 'scene.md'), '# Scene');
  await copyFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'), path.join(directory, 'Scenes', 'plate.png'));
  await copyFile(path.join(root, 'tests', 'fixtures', 'gallery-video', 'swatches-vp8.webm'), path.join(directory, 'clip.webm'));
  await chromeCommand(page, 'Add object', 'Add Directory');
  await expect(page.getByText('1 objects · 0 links')).toBeVisible();
  const snapshot = (await page.evaluate(() => window.forge.project.view())).value;
  assert.equal(snapshot.revision, 1);
  const node = snapshot.space.nodes[0];
  assert.equal(node.content.typeId, 'forge.directory');
  const region = () => page.getByRole('region', { name: 'Project Directory' });
  const card = () => page.locator('.react-flow__node[data-id="' + node.id + '"]');
  const preview = () => card().locator('[aria-label="Directory preview"]');
  const treeEntry = name => region().getByRole('button', { name, exact: true });
  const choose = async (target, command) => {
    await treeEntry(target).click({ button: 'right' });
    await page.getByRole('menu', { name: 'Directory actions' }).getByRole('menuitem', { name: command, exact: true }).click();
  };
  const dialog = () => page.getByRole('dialog');
  const back = () => page.getByRole('button', { name: 'Back', exact: true }).click();
  const thumbnail = button => expect.poll(async () => button.locator('img').evaluateAll(images =>
    images.some(image => image.complete && image.naturalWidth > 0)), { timeout: 20000 }).toBe(true);
  const createFolder = async name => {
    await choose('Project root', 'New folder…');
    await dialog().getByLabel('Folder name').fill(name);
    await dialog().getByRole('button', { name: 'Create folder', exact: true }).click();
    await expect(treeEntry(name)).toBeVisible();
  };
  await expect(preview().getByText('Project root', { exact: true })).toBeVisible();
  await expect(preview().getByText('draft.txt', { exact: true })).toBeVisible();
  await expect(preview().getByText('plate.png', { exact: true })).toHaveCount(0);
  const external = path.join(directory, 'external.txt');
  await writeFile(external, 'Added while Space is open');
  await expect(preview().getByText('external.txt', { exact: true })).toBeVisible({ timeout: 5000 });
  await unlink(external);
  await expect(preview().getByText('external.txt', { exact: true })).toHaveCount(0);
  assert.deepEqual(await card().locator('.card-output-label').allTextContents(), ['File count', 'Folder size', 'Files', 'Path']);
  await card().dblclick();
  await expect(treeEntry('draft.txt')).toBeVisible();
  await expect(region().getByRole('table')).toHaveCount(0);
  await expect(region().getByText('.forge', { exact: true })).toHaveCount(0);
  await expect(treeEntry('Scenes')).toHaveAttribute('aria-expanded', 'false');
  await expect(treeEntry('Nested')).toHaveCount(0);
  await thumbnail(treeEntry('clip.webm'));
  await treeEntry('Scenes').click();
  await expect(treeEntry('Nested')).toHaveAttribute('aria-expanded', 'false');
  await thumbnail(treeEntry('plate.png'));
  await treeEntry('Nested').click();
  await expect(treeEntry('scene.md')).toBeVisible();
  const scene = path.join(directory, 'Scenes', 'Nested', 'scene.md');
  const externalScene = path.join(directory, 'Scenes', 'Nested', 'external.md');
  await rename(scene, externalScene);
  await expect(treeEntry('external.md')).toBeVisible();
  await expect(treeEntry('scene.md')).toHaveCount(0);
  await rename(externalScene, scene);
  await expect(treeEntry('scene.md')).toBeVisible();
  assert.ok((await treeEntry('Scenes').boundingBox()).x < (await treeEntry('Nested').boundingBox()).x);
  assert.ok((await treeEntry('Nested').boundingBox()).x < (await treeEntry('scene.md').boundingBox()).x);
  await choose('Scenes', 'Use for preview and outputs');
  await expect(treeEntry('Scenes').locator('.directory-preview-marker')).toHaveText('Preview');
  await back();
  await expect(preview().getByText('Scenes', { exact: true })).toBeVisible();
  await expect(preview().getByText('Nested', { exact: true })).toBeVisible();
  await expect(preview().getByText('plate.png', { exact: true })).toBeVisible();
  await expect(preview().getByText(/draft\.txt|scene\.md|clip\.webm/)).toHaveCount(0);
  await expect(preview().locator('button, input, a')).toHaveCount(0);
  await expect(preview()).toHaveCSS('pointer-events', 'none');
  await thumbnail(preview());
  const previewImage = preview().getByText('plate.png', { exact: true }).locator('xpath=..').locator('img');
  const initialImage = await previewImage.getAttribute('src');
  const replacement = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 32; canvas.height = 32;
    const context = canvas.getContext('2d');
    context.fillStyle = '#d4153f';
    context.fillRect(0, 0, 32, 32);
    return canvas.toDataURL().split(',')[1];
  });
  const swap = path.join(directory, 'Scenes', 'replacement.png');
  await writeFile(swap, Buffer.from(replacement, 'base64'));
  await rename(swap, path.join(directory, 'Scenes', 'plate.png'));
  await expect.poll(() => previewImage.evaluateAll((images, previous) =>
    images.some(image => image.complete && image.naturalWidth > 0 && image.src !== previous), initialImage)).toBe(true);
  await card().press('Enter');
  await expect(treeEntry('scene.md')).toBeVisible();
  await treeEntry('Nested').click();
  await back();
  await card().press('Enter');
  await expect(treeEntry('Scenes')).toHaveAttribute('aria-expanded', 'true');
  await expect(treeEntry('Nested')).toHaveAttribute('aria-expanded', 'false');
  await expect(treeEntry('scene.md')).toHaveCount(0);

  await choose('Scenes', 'New file…');
  await dialog().getByLabel('File name').fill('created-from-forge.txt');
  await dialog().getByRole('button', { name: 'Create file', exact: true }).click();
  await expect(treeEntry('created-from-forge.txt')).toBeVisible();
  await back();
  await expect(preview().getByText('created-from-forge.txt', { exact: true })).toBeVisible();
  await card().press('Enter');
  await expect(treeEntry('created-from-forge.txt')).toBeVisible();

  await createFolder('Briefs');
  await choose('Briefs', 'New file…');
  await dialog().getByLabel('File name').fill('blank.txt');
  await dialog().getByRole('button', { name: 'Create file', exact: true }).click();
  await expect(treeEntry('blank.txt')).toBeVisible();
  assert.equal(await readFile(path.join(directory, 'Briefs', 'blank.txt'), 'utf8'), '');
  await choose('draft.txt', 'Rename…');
  await dialog().getByLabel('New name').fill('revised.txt');
  await writeFile(path.join(directory, 'draft.txt'), 'External sample');
  await dialog().getByRole('button', { name: 'Save name' }).click();
  await expect(dialog().getByRole('alert')).toHaveText('This entry changed. Refresh Directory and try again');
  assert.equal(await readFile(path.join(directory, 'draft.txt'), 'utf8'), 'External sample');
  await dialog().getByRole('button', { name: 'Cancel', exact: true }).click();
  await choose('Project root', 'Refresh tree');
  await expect.poll(() => page.evaluate(async input => {
    const result = await window.forge.project.directoryList(input);
    return result.value?.entries.find(entry => entry.name === 'draft.txt')?.bytes;
  }, { projectId: snapshot.space.projectId, nodeId: node.id, folder: [] })).toBe(15);
  await choose('draft.txt', 'Rename…');
  await dialog().getByLabel('New name').fill('revised.txt');
  await dialog().getByRole('button', { name: 'Save name' }).click();
  await expect(treeEntry('revised.txt')).toBeVisible();
  await choose('revised.txt', 'Copy');
  await choose('Project root', 'Paste');
  await expect(treeEntry('revised (copy).txt')).toBeVisible();
  assert.equal(await readFile(path.join(directory, 'revised (copy).txt'), 'utf8'), 'External sample');
  await choose('revised.txt', 'Cut');
  await choose('Briefs', 'Paste');
  await expect(region().getByText('Entry moved')).toBeVisible();
  const moved = path.join(directory, 'Briefs', 'revised.txt');
  assert.equal(await readFile(moved, 'utf8'), 'External sample');
  await assert.rejects(readFile(path.join(directory, 'revised.txt')), { code: 'ENOENT' });
  await choose('revised.txt', 'Delete…');
  await expect(region().getByText('Delete canceled')).toBeVisible();
  assert.equal(await readFile(moved, 'utf8'), 'External sample');
  await app.evaluate(() => { globalThis.directoryFixture.response = 1; });
  await choose('revised.txt', 'Delete…');
  await expect(region().getByText('Entry deleted')).toBeVisible();
  assert.deepEqual(await readdir(path.join(directory, 'Briefs')), ['blank.txt']);
  assert.deepEqual(await app.evaluate(() => globalThis.directoryFixture.confirmations), ['Delete revised.txt?', 'Delete revised.txt?']);
  await choose('Scenes', 'Copy');
  await choose('Briefs', 'Paste');
  await expect(region().getByText('Entry copied')).toBeVisible();
  assert.equal(await readFile(path.join(directory, 'Briefs', 'Scenes', 'Nested', 'scene.md'), 'utf8'), '# Scene');
  assert.equal(await readFile(path.join(directory, 'Scenes', 'Nested', 'scene.md'), 'utf8'), '# Scene');
  const captured = await app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    return image.toPNG().toString('base64');
  });
  await writeFile(path.join(run, 'directory-tree.png'), Buffer.from(captured, 'base64'));

  await app.close();
  app = await launch();
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: 'Directory fixture' }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await expect(preview().getByText('Scenes', { exact: true })).toBeVisible();
  await expect(preview().getByText('plate.png', { exact: true })).toBeVisible();
  await card().dblclick();
  const baseScenes = region().locator('.directory-tree > .directory-branch > .directory-children > .directory-branch > .directory-entry')
    .filter({ has: page.getByText('Scenes', { exact: true }) });
  await expect(baseScenes).toHaveAttribute('aria-expanded', 'true');
  await expect(treeEntry('Nested')).toHaveAttribute('aria-expanded', 'false');
  await expect(treeEntry('Briefs')).toHaveAttribute('aria-expanded', 'true');
  const confirmed = (await page.evaluate(() => window.forge.project.view())).value;
  assert.equal(confirmed.revision, 2);
  assert.deepEqual(JSON.parse(confirmed.space.nodes[0].content.payload).folder, ['Scenes']);
  assert.equal(confirmed.space.nodes[0].id, node.id);

  const scenes = path.join(directory, 'Scenes');
  await Promise.all(Array.from({ length: 13 }, (_, index) =>
    writeFile(path.join(scenes, 'z-item-' + String(index).padStart(2, '0') + '.txt'), 'Fixture')));
  await back();
  await chromeCommand(page, 'View', 'Reset view');
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  const rows = preview().locator('li');
  const more = preview().locator('.directory-preview-more');
  await expect(rows).toHaveCount(8);
  const total = (await readdir(scenes)).length;
  await expect(more).toHaveText('+' + (total - 8) + ' more');
  const corner = card().getByRole('button', { name: 'Resize Directory', exact: true });
  const resize = async delta => {
    await expect(corner).toBeEnabled();
    const bounds = await corner.boundingBox();
    assert(bounds);
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + delta, { steps: 8 });
    await page.mouse.up();
  };
  await resize(78);
  await expect.poll(() => rows.count()).toBeGreaterThan(8);
  const expandedRows = await rows.count();
  assert.ok(expandedRows < total);
  await expect(more).toHaveText('+' + (total - expandedRows) + ' more');
  const footerLayout = await more.evaluate(footer => {
    const area = footer.parentElement;
    const ports = area.closest('.card').querySelector('.card-output-list');
    const free = area.clientHeight - area.querySelector('ul').offsetHeight - footer.offsetHeight -
      parseFloat(getComputedStyle(footer).marginTop);
    const styles = getComputedStyle(area);
    const maxUnused = parseFloat(styles.getPropertyValue('--directory-preview-media-row')) +
      parseFloat(styles.getPropertyValue('--directory-preview-row-gap'));
    return { free, maxUnused, abovePorts: footer.getBoundingClientRect().bottom <= ports.getBoundingClientRect().top };
  });
  assert.ok(footerLayout.free >= 0 && footerLayout.free <= footerLayout.maxUnused + 2 && footerLayout.abovePorts,
    'Directory preview should fit rows above the ports: ' + JSON.stringify(footerLayout));
  await resize(95);
  await expect(rows).toHaveCount(total);
  await expect(more).toHaveCount(0);
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await expect(corner).toBeInViewport();
  await corner.hover();
  await resize(-185);
  await expect(rows).toHaveCount(8);
  await expect(more).toHaveText('+' + (total - 8) + ' more');

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    platform: process.platform, directoryPortalFromSpace: true, projectStorageHidden: true,
    graphBranchesAndCollapsedState: true, selectedFolderPreview: true, imageAndVideoThumbnails: true,
    liveExternalTreeAndPreview: true, livePreviewAfterForgeEdit: true, refreshedPreviewThumbnail: true,
    previewFillsNodeOnResize: true, previewRemainingCount: true,
    staleRenameRejected: true, contextCreateRenameCopyAndCut: true, folderCopy: true,
    deleteCancelAndConfirmation: true, reopenedSameDirectoryPortal: true, projectRevisionRemains: confirmed.revision,
  }, null, 2) + '\n');
  console.log('Directory desktop PASS. Evidence: ' + run);
} finally {
  await app.close();
}
