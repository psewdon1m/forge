import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { rendererPage } from '../apps/desktop/renderer-assets.mjs';
import { stageDesktopRenderer } from '../scripts/desktop-renderer.mjs';
import { addLegacyResearch, chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'plain-load-'));
const mutableBuild = path.join(run, 'mutable-dist');
await cp(process.env.FORGE_DEV_RENDERER_DIR ?? path.join(root, 'dist'), mutableBuild, { recursive: true });
const staged = await stageDesktopRenderer(mutableBuild, path.join(run, 'sessions'));
const paths = Object.fromEntries(['scheme', 'intelligent', 'research', 'dataset'].map(name => [name, undefined]));
for (const name of await readdir(path.join(mutableBuild, 'assets'))) {
  for (const key of Object.keys(paths)) {
    if (name.startsWith(key + '-plain-') && name.endsWith('.js')) paths[key] = name;
  }
}
assert.ok(Object.values(paths).every(Boolean), 'Build must contain all four lazy chunks');

let app;
try {
  app = await _electron.launch({ executablePath, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    FORGE_DEV_RENDERER_DIR: staged.directory,
  } });
  await app.evaluate(({ dialog }, parentDirectory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [parentDirectory] });
  }, run);
  const page = await app.firstWindow();
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  await expect(page).toHaveURL(rendererPage('index.html'));
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Plain load qualification');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  for (const name of ['Schematic', 'Intelligent', 'Dataset']) {
    await chromeCommand(page, 'New node', name);
    await expect(page.locator('.react-flow__node').filter({ hasText: name }).first()).toBeVisible();
  }
  await addLegacyResearch(page);
  const view = await page.evaluate(() => window.forge.project.view());
  assert.equal(view.ok, true);
  const ids = Object.fromEntries(view.value.space.nodes.map(node => [node.label, node.id]));
  const canvas = page.getByRole('application');
  async function open(name) {
    await page.getByRole('button', { name: 'Fit all', exact: true }).click();
    await page.locator('.react-flow__node[data-id="' + ids[name] + '"]').press('Enter');
    return page.getByRole('region', { name, exact: true });
  }
  async function back() {
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(canvas).toBeVisible();
  }

  // The source build is replaced after startup, before the first import of any of these modules.
  for (const key of ['scheme', 'intelligent', 'research']) {
    const chunk = path.join(mutableBuild, 'assets', paths[key]);
    await rename(chunk, chunk + '.previous');
  }
  await writeFile(path.join(mutableBuild, 'index.html'), '<!doctype html><title>Rebuilt</title>');
  for (const [name, content] of [
    ['Schematic', 'Schematic canvas'], ['Intelligent', 'Intelligent context'], ['Research', 'Research sources'],
  ]) {
    const pane = await open(name);
    await expect(pane.getByLabel(content, { exact: true })).toBeVisible();
    await back();
  }
  assert.deepEqual(failures, []);

  // Also verify that a failed import of a genuinely missing chunk stays inside its Plain.
  const missing = path.join(staged.directory, 'assets', paths.dataset);
  await rename(missing, missing + '.missing');
  const failed = await open('Dataset');
  await expect(failed.getByRole('alert')).toHaveText('This panel could not load. Return to Space.');
  await back();
  await expect((await open('Research')).getByLabel('Research sources', { exact: true })).toBeVisible();
  await back();
  const after = await page.evaluate(() => window.forge.project.view());
  assert.equal(after.ok, true);
  assert.equal(after.value.revision, view.value.revision);
  assert.deepEqual(after.value.space, view.value.space);

  // A blank renderer can stay alive without acknowledging Quit.
  await app.evaluate(async ({ BrowserWindow, dialog }) => {
    globalThis.quitPrompts = [];
    dialog.showMessageBox = async (...args) => {
      globalThis.quitPrompts.push(args.at(-1));
      return { response: globalThis.quitPrompts.length - 1 };
    };
    globalThis.quitTestWindow = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html'));
    await globalThis.quitTestWindow.loadURL('about:blank');
  });
  async function trayQuit() {
    await app.evaluate(() => globalThis.forgeQualification.openTrayMenu());
    await expect.poll(() => app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some(window => window.isVisible() && window.webContents.getURL().endsWith('/tray-menu.html')))).toBe(true);
    const tray = app.windows().find(window => window.url().endsWith('/tray-menu.html'));
    assert.equal(tray.url(), rendererPage('tray-menu.html'));
    await tray.getByRole('menuitem', { name: 'Quit Forge', exact: true }).click();
  }
  await trayQuit();
  await expect.poll(() => app.evaluate(() => globalThis.quitPrompts.length)).toBe(1);
  const [prompt] = await app.evaluate(() => globalThis.quitPrompts);
  assert.equal(prompt.cancelId, 0);
  assert.deepEqual(prompt.buttons, ['Keep Forge open', 'Quit Forge']);
  assert.match(prompt.detail, /unsaved changes/);
  assert.equal(app.process().exitCode, null);
  await app.evaluate(() => globalThis.quitTestWindow.webContents.forcefullyCrashRenderer());
  const exit = once(app.process(), 'exit');
  await trayQuit();
  assert.equal((await exit)[0], 0);
  app = undefined;

  const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
  try {
    const reopened = await core.request({ kind: 'open', directory: path.join(run, 'Plain load qualification') });
    assert.equal(reopened.ok, true, JSON.stringify(reopened.error));
    const saved = await core.request({ kind: 'view' });
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.value.space, view.value.space);
  } finally {
    core.close();
  }
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    outcome: 'PASS', immutableDevelopmentRenderer: true, openedAfterSourceBuildReplaced: ['Schematic', 'Intelligent', 'Research'],
    failedLazyImportKeptBackAndProject: true, trayQuitAfterRendererCrash: true,
    trayQuitTimedOutWithoutAcknowledgement: true, cancelKeptForgeOpen: true, savedProjectReopened: true,
  }, null, 2) + '\n');
  console.log('Plain loading across a rebuild and missing-chunk recovery PASS. Evidence: ' + run);
} finally {
  await app?.close();
  await staged.cleanup();
}
