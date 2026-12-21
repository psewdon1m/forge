import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, isolateClipboard, operationNotice } from './chrome-command.mjs';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'project-chrome-'));
const first = path.join(run, 'First project');
const app = await _electron.launch({
  executablePath, args: [root],
  env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'profile') },
});

try {
  await isolateClipboard(app);
  const page = await app.firstWindow();
  const tabs = page.getByRole('group', { name: 'Open projects' });
  const active = name => tabs.getByRole('button', { name, exact: true });
  const title = page.locator('.window-title');
  const picker = directory => app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
  }, directory);
  const create = async (label, command) => {
    await picker(run);
    await command();
    await expect(active('Untitled')).toHaveAttribute('aria-current', 'page');
    const draft = await state();
    assert.equal(draft.temporary, true);
    await expect(page.locator('.canvas')).toBeFocused();
    await page.keyboard.press('Control+s');
    const dialog = page.getByRole('dialog', { name: 'Save Project As' });
    await dialog.getByLabel('Project name').fill(label);
    await dialog.getByRole('button', { name: 'Choose folder…' }).click();
    await expect.poll(async () => (await state()).space.title).toBe(label);
    assert.equal((await state()).space.projectId, draft.space.projectId);
    await expect(active(label)).toHaveAttribute('aria-current', 'page');
    await expect(title.locator('.window-product')).toHaveText('Forge ' + version);
    await expect(title.getByRole('navigation', { name: 'Workspace path' }).locator('.window-project')).toHaveText(label);
  };
  const visibleItems = () => page.getByRole('menu').getByRole('menuitem').allTextContents();
  const state = () => page.evaluate(async () => (await window.forge.project.view()).value);
  const capture = async name => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const image = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, {
        stayHidden: true, stayAwake: true,
      })).toPNG().toString('base64'));
    await writeFile(path.join(run, name), Buffer.from(image, 'base64'));
  };

  const assertWindowGutters = firstTabControl => page.evaluate(control => {
    const left = selector => document.querySelector(selector).getBoundingClientRect().left;
    const right = selector => window.innerWidth - document.querySelector(selector).getBoundingClientRect().right;
    const glyphInset = (selector, edge) => {
      const svg = document.querySelector(selector);
      const bounds = svg.getBBox();
      const stroke = Number.parseFloat(getComputedStyle(svg).strokeWidth) / 2;
      const matrix = svg.getScreenCTM();
      const x = edge === 'left' ? bounds.x - stroke : bounds.x + bounds.width + stroke;
      const screen = new DOMPoint(x, bounds.y).matrixTransform(matrix).x;
      return Math.round(edge === 'left' ? screen : window.innerWidth - screen);
    };
    const project = control === '.add-project' ? glyphInset('.add-project svg', 'left') : left(control);
    const leftGutters = [project, left('.window-title .brand-mark'), left('.command-menus')];
    const rightGutters = [];
    if (control === '.project-tab') {
      leftGutters.push(left('.tools'), left('.statusbar > :first-child'));
      rightGutters.push(right('.command-actions'), glyphInset('.zoom button:last-child svg', 'right'), right('.space-minimap'));
    }
    return { left: leftGutters, right: rightGutters };
  }, firstTabControl).then(gutters => assert.deepEqual(gutters, firstTabControl === '.project-tab'
    ? { left: [18, 18, 18, 18, 18], right: [18, 18, 18] }
    : { left: [18, 18, 18], right: [] }));

  await expect(page.locator('.workspace-header, .titlebar, .react-flow__background')).toHaveCount(0);
  await assertWindowGutters('.add-project');
  await page.getByRole('button', { name: 'File', exact: true }).press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'New Project', exact: true })).toBeFocused();
  for (const command of ['Settings', 'Logs', 'Documentation', 'Quit']) {
    await expect(page.getByRole('menuitem', { name: command, exact: true })).toBeVisible();
  }
  await page.getByRole('menuitem', { name: 'New Project', exact: true }).press('Escape');
  await expect(page.getByRole('button', { name: 'File', exact: true })).toBeFocused();
  await expect(page.getByRole('menu', { name: 'File', exact: true })).toHaveCount(0);
  await assert.rejects(readdir(first), { code: 'ENOENT' });
  await create('First project', async () => {
    await page.getByRole('button', { name: 'File', exact: true }).press('Control+Shift+KeyN');
    await expect(active('Untitled')).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: 'New project', exact: true }).click();
    await expect(active('Untitled1')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await tabs.getByRole('button', { name: 'Close Untitled1', exact: true }).click();
    await expect(active('Untitled')).toHaveAttribute('aria-current', 'page');
    await expect(active('Untitled1')).toHaveCount(0);
  });
  const manifest = JSON.parse(await readFile(path.join(first, '.forge', 'project.json'), 'utf8'));
  assert.equal(manifest.projectId, (await state()).space.projectId);
  await assert.rejects(readdir(path.join(run, 'profile', 'Draft Projects')), { code: 'ENOENT' });
  const duplicate = await page.evaluate(() => window.forge.project.create('First project'));
  assert.equal(duplicate.error?.code, 'PROJECT_FOLDER_EXISTS');
  assert.equal((await state()).space.projectId, manifest.projectId);
  await page.getByRole('button', { name: 'Note', exact: true }).click();
  const note = page.getByLabel('Note text');
  await expect(note).toBeFocused();
  await note.fill('Retained note');
  await note.press('Control+s');
  await expect(operationNotice(page, 'Save', 'success')).toBeVisible();
  await expect.poll(async () => (await state()).space.nodes[0].content.text).toBe('Retained note');
  await note.press('Escape');
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await create('Second project', () => page.getByRole('button', { name: 'New project', exact: true }).click());
  await active('First project').click();
  await expect(active('First project')).toHaveAttribute('aria-current', 'page');
  await expect.poll(async () => (await state()).viewport.zoom).toBeGreaterThan(1);
  await page.getByText('Retained note', { exact: true }).dblclick();
  await note.fill('Saved when switching tabs');
  await active('Second project').click();
  await expect(active('Second project')).toHaveAttribute('aria-current', 'page');
  await active('First project').click();
  await expect(active('First project')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Saved when switching tabs', { exact: true })).toBeVisible();
  assert.equal((await state()).space.nodes[0].content.text, 'Saved when switching tabs');
  await expect(operationNotice(page, 'Switch project', 'warning')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('Retained note', { exact: true })).toBeVisible();
  await page.getByText('Retained note', { exact: true }).dblclick();
  await note.fill('Draft to discard');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await page.getByRole('dialog', { name: 'Revert to Saved Project?' }).getByRole('button', { name: 'Revert project' }).click();
  await expect(page.getByText('Retained note', { exact: true })).toBeVisible();
  await expect(active('First project')).toHaveAttribute('aria-current', 'page');

  const archiveDirectory = path.join(first, '.archive');
  await mkdir(path.join(first, 'Media', 'Empty'), { recursive: true });
  await writeFile(path.join(first, 'Media', 'source.txt'), 'External working file');
  await writeFile(path.join(first, '.project-info'), 'Hidden working file');
  await assert.rejects(readdir(archiveDirectory), { code: 'ENOENT' });
  await page.getByRole('button', { name: 'File', exact: true }).click();
  const archiveButton = page.getByRole('menuitem', { name: 'Archive', exact: true });
  await expect(archiveButton.locator('svg')).toHaveCount(1);
  await archiveButton.click();
  await expect(operationNotice(page, 'Archive', 'success')).toBeVisible();
  const [firstArchive] = await readdir(archiveDirectory);
  assert.match(firstArchive, /^First project_\d{2}-\d{2}-\d{4}_\d{2}-\d{2}\.zip$/);
  await rename(path.join(archiveDirectory, firstArchive), path.join(archiveDirectory, 'Earlier backup.zip'));
  const current = await state();
  const archiveAgain = input => page.evaluate(input => window.forge.project.archive(input), input);
  const archiveScope = { projectId: current.space.projectId, baseRevision: current.revision };
  const archived = await archiveAgain(archiveScope);
  assert.equal(archived.ok, true, JSON.stringify(archived.error));
  const zip = path.join(first, archived.value);
  const files = execFileSync('tar.exe', ['-tf', zip], { encoding: 'utf8' }).trim().split(/\r?\n/);
  for (const file of ['.forge/project.json', '.forge/workspace.sqlite', '.project-info', 'Media/source.txt', 'Media/Empty/']) {
    assert.ok(files.includes(file), 'Missing archive member ' + file);
  }
  assert.ok(!files.some(file => /^\.archive\/|^\.forge\/(writer\.lock|workspace\.sqlite-)/.test(file)));
  const extracted = path.join(run, 'Extracted archive');
  await mkdir(extracted);
  execFileSync('tar.exe', ['-xf', zip, '-C', extracted]);
  assert.equal(await readFile(path.join(extracted, 'Media', 'source.txt'), 'utf8'), 'External working file');
  const verifier = new CoreClient(path.join(root, '.local', 'bin', 'forge-core.exe'));
  try {
    const reopened = await verifier.request({ kind: 'open', directory: extracted });
    assert.equal(reopened.ok, true, JSON.stringify(reopened.error));
    assert.deepEqual(reopened.value.space, current.space);
  } finally { verifier.close(); }
  assert.equal((await archiveAgain({ ...archiveScope, baseRevision: current.revision - 1 })).error?.code, 'REVISION_CONFLICT');

  const beforeVersion = await state();
  const entries = await readdir(run);
  await page.keyboard.press('Control+Shift+s');
  await expect.poll(async () => (await state()).revision).toBe(beforeVersion.revision + 1);
  assert.deepEqual((await state()).space, beforeVersion.space);
  assert.deepEqual(await readdir(run), entries);
  const history = await page.evaluate(() => window.forge.project.history());
  assert.equal(history.value[0].reason, 'saveVersion');
  await expect(tabs.locator('[data-project-tab]')).toHaveCount(2);
  await expect(active('First project')).toHaveAttribute('aria-current', 'page');
  await active('Second project').click();
  await expect(active('Second project')).toHaveAttribute('aria-current', 'page');
  await picker(first);
  await chromeCommand(page, 'File', 'Merge Project…');
  await expect.poll(async () => (await state()).space.nodes.length).toBe(1);
  const merged = await state();
  assert.equal(merged.space.nodes[0].content.text, 'Retained note');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', 'Undo (Ctrl+Z)');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await state()).space.nodes.length).toBe(0);
  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  await expect(redo).toHaveAttribute('title', 'Redo (Ctrl+Shift+Z)');
  await expect(redo).toBeEnabled();
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => (await state()).space.nodes.length).toBe(1);
  await page.getByText('Retained note', { exact: true }).click();
  await chromeCommand(page, 'Edit', 'Cut');
  await expect.poll(async () => (await state()).space.nodes.length).toBe(0);
  await chromeCommand(page, 'Edit', 'Paste');
  await expect.poll(async () => (await state()).space.nodes.length).toBe(1);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = await visibleItems();
  for (const command of ['Cut', 'Copy', 'Paste', 'Delete', 'Project Settings…', 'Project Info…']) {
    assert(edit.some(item => item.startsWith(command)));
  }
  await page.getByRole('menuitem', { name: 'Project Info…' }).click();
  await expect(page.getByRole('dialog', { name: 'Project Info' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Project Info' }).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'View', exact: true }).click();
  for (const command of ['Minimize', 'Maximize / Restore', 'Full screen', 'Close window']) {
    await expect(page.getByRole('menuitem', { name: command, exact: true })).toBeVisible();
  }
  await page.getByRole('menuitem', { name: 'Space' }).press('Escape');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 680));
  await assertWindowGutters('.project-tab');
  await capture('workspace.png');
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'File', exact: true })).toBeVisible();
  await capture('file-menu.png');
  await expect(page.getByRole('menuitem', { name: 'Projects', exact: true })).toHaveCount(0);
  const openRecent = page.getByRole('menuitem', { name: 'Open Recent', exact: true });
  await openRecent.hover();
  await expect(page.getByRole('menu', { name: 'Open Recent' })).toBeVisible();
  await expect(page.getByRole('menu', { name: 'File', exact: true })).toBeVisible();
  await openRecent.press('ArrowRight');
  await expect(page.getByRole('menu', { name: 'Open Recent' }).getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await page.getByRole('menuitem', { name: 'Close Project', exact: true }).click();
  await expect(active('First project')).toHaveAttribute('aria-current', 'page');
  await expect(active('Second project')).toHaveCount(0);
  await chromeCommand(page, 'File', 'Open Recent');
  await page.getByRole('menu', { name: 'Open Recent' }).getByRole('menuitem', { name: 'Second project', exact: true }).click();
  await expect(active('Second project')).toHaveAttribute('aria-current', 'page');
  await chromeCommand(page, 'File', 'Close All Projects');
  await expect(tabs.locator('[data-project-tab]')).toHaveCount(0);
  await expect(title).toContainText('No project');
  const recent = page.getByRole('region', { name: 'Recent projects' });
  for (const name of ['First project', 'Second project', 'First project']) {
    await recent.getByRole('button', { name, exact: true }).click({ modifiers: ['Control'] });
  }
  await expect(tabs.locator('[data-project-tab]')).toHaveCount(2);
  await expect(title).toContainText('No project');
  await expect(recent).toBeVisible();
  await active('Second project').click();
  await expect(active('Second project')).toHaveAttribute('aria-current', 'page');
  assert.equal((await state()).space.title, 'Second project');
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    outcome: 'PASS', twoProjects: true, firstSaveFromDraft: true, savedVersionInPlace: true, mergeUndoRedo: true, cutAndPaste: true,
    draftSavedOnSwitch: true, viewportRetained: true, reopenedRecent: true,
  }));
  console.log('Forge chrome passed:', run);
} finally {
  await app.close();
}
