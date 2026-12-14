import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'unsaved-project-'));
const project = path.join(run, 'Close guard');
const launch = () => _electron.launch({
  executablePath, args: [root],
  env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') },
});
let app = await launch();

try {
  let page = await app.firstWindow();
  page.setDefaultTimeout(8_000);
  const dirtyDialog = () => page.getByRole('dialog', { name: 'Unsaved changes', exact: true });
  const noteCard = () => page.locator('.react-flow__node:has(.note-card)');
  const noteBody = () => noteCard().locator('.card-body');
  const editor = () => page.locator('.canvas').getByLabel('Note text');
  const readText = () => page.evaluate(async () => (await window.forge.project.view()).value?.space.nodes[0]?.content.text ?? '');
  const storedNotes = () => page.evaluate(async () => (await window.forge.project.view()).value.space.nodes.length);
  const visible = () => app.evaluate(({ BrowserWindow }) => Boolean(BrowserWindow.getAllWindows()[0]?.isVisible()));
  const recent = async () => {
    await chromeCommand(page, 'File', 'Open Recent');
    await page.getByRole('menu', { name: 'Open Recent' }).getByRole('menuitem', { name: 'Close guard', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Close guard', exact: true })).toBeVisible();
  };
  await app.evaluate(({ dialog }, locations) => {
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project],
    });
  }, { parent: run, project: project });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Close guard');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Close guard', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Note', exact: true }).click();
  await expect(noteCard()).toBeVisible();
  await expect(editor()).toBeFocused();
  await expect(noteBody()).toHaveText('');
  await expect(noteCard().locator('.card-head, .card-body strong, .card svg')).toHaveCount(0);
  const card = noteCard().locator('.note-card');
  assert.deepEqual(await card.evaluate(node => {
    const { borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth } = getComputedStyle(node);
    return [borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth];
  }), ['0px', '0px', '0px', '1px']);
  await expect(noteCard().locator('.react-flow__handle-right[title="TextContent"]')).toHaveCount(1);
  await expect(noteCard().locator('.card-output-label:not(.card-input-label)')).toHaveText('Text');
  assert.deepEqual(await card.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const label = node.querySelector('.card-output-label:not(.card-input-label)').getBoundingClientRect();
    const port = node.querySelector('.react-flow__handle-right').getBoundingClientRect();
    const body = node.querySelector('.card-body').getBoundingClientRect();
    return {
      inside: label.left >= bounds.left && label.right <= bounds.right,
      beforePort: label.right < port.left,
      aligned: Math.abs((label.top + label.bottom) - (port.top + port.bottom)) <= 2,
      clearOfText: body.bottom <= label.top,
    };
  }), { inside: true, beforePort: true, aligned: true, clearOfText: true });
  const oneLine = await noteBody().evaluate(node => node.getBoundingClientRect().height);
  await editor().fill('One\nTwo\nThree');
  await expect.poll(() => noteBody().evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThan(oneLine * 2.8);
  await editor().clear();
  await editor().press('Control+s');
  await expect(noteCard()).toBeVisible();
  assert.equal(await storedNotes(), 0);
  await editor().press('Escape');
  await expect(noteCard()).toHaveCount(0);
  assert.equal(await storedNotes(), 0);

  const canvasState = () => page.locator('.canvas').evaluate(canvas => {
    const pane = canvas.querySelector('.react-flow__pane');
    const viewport = canvas.querySelector('.react-flow__viewport');
    const node = canvas.querySelector('.react-flow__node');
    return {
      pane: pane.className, cursor: getComputedStyle(pane).cursor,
      transform: viewport.style.transform, width: node?.offsetWidth,
      height: node?.offsetHeight, selected: node?.classList.contains('selected'),
    };
  });
  await page.getByRole('button', { name: 'Fit all', exact: true }).focus();
  const beforeSpace = await canvasState();
  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  assert.deepEqual(await canvasState(), beforeSpace);
  await page.keyboard.up('Space');
  assert.deepEqual(await canvasState(), beforeSpace);

  await page.getByRole('button', { name: 'View', exact: true }).click();
  const viewMenu = page.getByRole('menu', { name: 'View', exact: true });
  for (const item of await viewMenu.locator('[role=menuitem], [role=menuitemcheckbox]').all()) {
    await expect(item.locator('.command-icon > svg')).toHaveCount(1);
  }
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Note', exact: true }).click();
  await expect(editor()).toBeFocused();
  await expect(noteCard().locator('.card-body').getByRole('button')).toHaveCount(0);
  await expect(editor()).toHaveCSS('border-width', '0px');
  await expect(editor()).toHaveCSS('outline-style', 'none');
  await expect(editor()).toHaveCSS('resize', 'none');
  await expect(page.locator('.canvas')).toBeVisible();
  await expect(page.locator('.plain-workbench')).toHaveCount(0);
  await editor().pressSequentially('Draft with spaces');
  await expect(editor()).toHaveValue('Draft with spaces');
  assert.equal(await readText(), '');

  await chromeCommand(page, 'File', 'Close Project');
  await expect(dirtyDialog()).toBeVisible();
  const [cancel, discard, save] = await dirtyDialog().getByRole('button').evaluateAll(buttons =>
    buttons.map(button => ({ left: button.offsetLeft, top: button.offsetTop })));
  assert.equal(cancel.top, discard.top);
  assert.equal(discard.top, save.top);
  assert.ok(cancel.left < discard.left && discard.left < save.left);
  await dirtyDialog().getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor()).toHaveValue('Draft with spaces');

  await page.getByRole('button', { name: 'Close Close guard', exact: true }).click();
  await expect(dirtyDialog()).toBeVisible();
  const writer = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
  try {
    writer.exec('BEGIN IMMEDIATE');
    await dirtyDialog().getByRole('button', { name: 'Save and close', exact: true }).click();
    await expect(dirtyDialog().getByRole('alert')).toContainText('could not save');
    assert.equal(await readText(), '');
  } finally {
    writer.close();
  }
  await dirtyDialog().getByRole('button', { name: 'Save and close', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No project', exact: true })).toBeVisible();
  await recent();
  assert.equal(await readText(), 'Draft with spaces');
  await noteCard().dblclick();
  await editor().clear();
  await editor().press('Control+s');
  await expect(editor()).toBeFocused();
  assert.equal(await readText(), 'Draft with spaces');
  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 30 } });
  await expect(noteCard()).toHaveCount(0);
  assert.equal(await storedNotes(), 0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(noteBody()).toHaveText('Draft with spaces');
  await noteCard().dblclick();
  await editor().fill('Discard on closing the tab');
  await chromeCommand(page, 'File', 'Close Project');
  await dirtyDialog().getByRole('button', { name: 'Close without saving', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No project', exact: true })).toBeVisible();
  await recent();
  await expect(noteBody()).toHaveText('Draft with spaces');
  assert.equal(await readText(), 'Draft with spaces');

  await noteCard().dblclick();
  await editor().fill('Discard on closing the window');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await dirtyDialog().getByRole('button', { name: 'Close without saving', exact: true }).click();
  await expect.poll(visible).toBe(false);
  await app.evaluate(() => globalThis.forgeQualification.showForge());
  await expect(noteBody()).toHaveText('Draft with spaces');
  assert.equal(await readText(), 'Draft with spaces');

  await app.evaluate(() => globalThis.forgeQualification.showForge());
  await noteCard().dblclick();
  await editor().fill('Saved from Windows close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await expect(dirtyDialog()).toBeVisible();
  assert.equal(await visible(), true);
  await dirtyDialog().getByRole('button', { name: 'Save and close', exact: true }).click();
  await expect.poll(visible).toBe(false);
  assert.equal(await readText(), 'Saved from Windows close');
  await app.evaluate(() => globalThis.forgeQualification.showForge());

  await noteCard().dblclick();
  await editor().fill('Saved before Quit');
  await chromeCommand(page, 'File', 'Quit');
  await expect(dirtyDialog()).toBeVisible();
  const exit = once(app.process(), 'exit');
  await dirtyDialog().getByRole('button', { name: 'Save and close', exact: true }).click();
  assert.equal((await exit)[0], 0);

  app = await launch();
  page = await app.firstWindow();
  await recent();
  assert.equal(await readText(), 'Saved before Quit');
  const assetFile = path.join(run, 'Project notes.txt');
  await writeFile(assetFile, 'Original text file.');
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, assetFile);
  await page.getByRole('button', { name: 'Import files', exact: true }).click();
  const asset = page.locator('.react-flow__node').filter({ hasText: 'Project notes.txt' });
  await expect(asset).toBeVisible();
  await asset.dblclick();
  let viewer = page.getByRole('dialog', { name: 'Project notes.txt' });
  await expect(viewer.getByText('Original text file.')).toBeVisible();
  await expect(viewer.getByRole('textbox')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await chromeCommand(page, 'File', 'Close All Projects');
  await expect(page.getByRole('heading', { name: 'No project', exact: true })).toBeVisible();
  await recent();
  await asset.dblclick();
  viewer = page.getByRole('dialog', { name: 'Project notes.txt' });
  await expect(viewer.getByText('Original text file.')).toBeVisible();
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    outcome: 'PASS', spaceKeyStable: true, spacesInNote: true, inlineNote: true, viewIcons: true,
    closeProject: true, cancelPreservedDraft: true, failedSaveKeptProjectOpen: true, nativeClose: true, quit: true,
    readOnlyViewingLeavesNoDraft: true, discardOnTabClose: true, discardOnWindowClose: true,
  }));
  console.log('Unsaved project guard PASS:', run);
} finally {
  if (app.process().exitCode === null) await app.close();
}
