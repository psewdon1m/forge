import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, openSettings, operationNotice, expectNoticeDetail } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'space-navigation-'));
const project = path.join(run, 'Space navigation');
const source = path.join(run, 'Import.txt');
await writeFile(source, 'Import continued while Forge was hidden.');

function launch() {
  return _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'profile') },
  });
}

let app = await launch();
try {
  let page = await app.firstWindow();
  page.setDefaultTimeout(8_000);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const canvas = () => page.locator('.canvas');
  const menu = name => page.getByRole('menu', { name, exact: true });
  const view = () => page.evaluate(async () => (await window.forge.project.view()).value);
  const clickCanvas = (x = 410, y = 180, button = 'left') =>
    canvas().locator('.react-flow__pane').click({ position: { x, y }, button, force: true });
  const nativeWindow = () => app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html'));
    return { id: win?.id, visible: win?.isVisible(), tray: globalThis.forgeQualification.hasTray() };
  });
  const nativeTrayMenu = () => app.evaluate(({ BrowserWindow, screen }) => {
    const popup = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/tray-menu.html'));
    if (!popup) return null;
    const bounds = popup.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    return { visible: popup.isVisible(), inWorkArea: bounds.x >= area.x && bounds.y >= area.y &&
      bounds.x + bounds.width <= area.x + area.width && bounds.y + bounds.height <= area.y + area.height };
  });
  async function openTrayMenu(button) {
    await app.evaluate((_electron, mouseButton) => { globalThis.forgeQualification.openTrayMenu(mouseButton); }, button);
    await expect.poll(nativeTrayMenu).toMatchObject({ visible: true, inWorkArea: true });
    return app.windows().find(window => window.url().endsWith('/tray-menu.html'));
  }
  await app.evaluate(({ dialog }, locations) => {
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project],
    });
  }, { parent: run, project: project });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Space navigation');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Space navigation', exact: true })).toBeVisible();
  const resources = page.getByRole('group', { name: 'Active project resource usage' });
  await expect(resources.getByText(/^\d+ FPS$/)).toBeVisible();
  await expect(resources.getByRole('img', { name: /^(Smooth|Slow|Very slow)$/ })).toBeVisible();
  if (process.platform === 'win32') {
    await expect(resources.getByText(/^CPU .+%$/)).toBeVisible({ timeout: 10_000 });
    await expect(resources.getByText(/^RAM .+ (B|KB|MB|GiB)$/)).toBeVisible();
    await expect(resources.getByText(/^Disk .+ (B|KB|MB|GiB)$/)).toBeVisible();
  }
  const active = page.locator('.project-tab[data-active=true]');
  const tabName = active.getByRole('button', { name: 'Space navigation', exact: true });
  const tabClose = active.getByRole('button', { name: 'Close Space navigation', exact: true });
  const background = element => element.evaluate(node => getComputedStyle(node).backgroundColor);
  assert.equal(await background(page.locator('.window-caption')), 'rgb(21, 21, 20)');
  assert.equal(await background(page.locator('.project-tabbar')), 'rgb(21, 21, 20)');
  assert.equal(await background(page.locator('.command-row')), 'rgba(0, 0, 0, 0)');
  assert.equal(await page.locator('.project-tabbar').evaluate(node => getComputedStyle(node).borderTopWidth), '0px');
  const resting = await background(active);
  await tabName.hover();
  const hovering = await background(active);
  assert.notEqual(hovering, resting);
  assert.equal(await background(tabName), 'rgba(0, 0, 0, 0)');
  await tabClose.hover();
  assert.equal(await background(active), hovering);
  assert.equal(await background(tabClose), 'rgba(0, 0, 0, 0)');
  const tools = page.getByLabel('Canvas controls');
  await expect(tools.getByRole('button', { name: 'Select', exact: true })).toHaveCount(0);
  await expect(tools.getByRole('button', { name: 'Links', exact: true })).toHaveCount(0);
  await chromeCommand(page, 'View', 'Data Links…');
  await expect(page.getByRole('region', { name: 'Data Links' })).toBeVisible();
  await page.getByRole('button', { name: 'Close links', exact: true }).click();

  await clickCanvas(410, 180, 'right');
  await expect(menu('Space actions')).toBeVisible();
  for (const name of ['Note', 'New node', 'Import files']) {
    await expect(menu('Space actions').getByRole('menuitem', { name, exact: true })).toBeEnabled();
  }
  await menu('Space actions').getByRole('menuitem', { name: 'Note', exact: true }).click();
  const noteEditor = canvas().getByLabel('Note text');
  await expect(noteEditor).toBeFocused();
  await noteEditor.press('Space');
  await noteEditor.press('Space');
  await expect(noteEditor).toHaveValue('  ');
  await noteEditor.fill('Space navigation note');
  await noteEditor.press('Escape');
  await expect.poll(async () => (await view()).space.nodes.length).toBe(1);
  const note = (await view()).space.nodes[0];
  assert(Math.abs(note.position.x - 410) <= 16 && Math.abs(note.position.y - 180) <= 16);

  const map = page.getByRole('group', { name: 'Space minimap' });
  await expect(map.locator('.minimap-node[data-selected=true]')).toHaveCount(1);
  assert.deepEqual(await map.locator('.minimap-viewport').evaluate(node => {
    const style = getComputedStyle(node);
    return [style.fill, style.stroke, style.strokeDasharray, style.strokeWidth];
  }), ['none', 'rgb(0, 0, 0)', 'none', '0.65px']);
  const position = () => canvas().locator('.react-flow__viewport').evaluate(element => element.style.transform);
  const initial = await position();
  await map.click({ position: { x: 184, y: 13 } });
  await expect.poll(position).not.toBe(initial);
  await page.getByRole('button', { name: 'Reset view', exact: true }).click();
  await expect(page.getByLabel('Zoom level')).toHaveText('100%');
  await expect(canvas()).toBeFocused();
  const pane = await canvas().locator('.react-flow__pane').boundingBox();
  assert(pane);
  const revisionBeforePan = (await view()).revision;
  const beforeSpaceDrag = await position();
  await page.mouse.move(pane.x + 90, pane.y + 210);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.down('Space');
  try {
    await expect(canvas()).toHaveAttribute('data-space-pan', 'true');
    await page.mouse.down();
    await page.mouse.move(pane.x + 170, pane.y + 252, { steps: 5 });
    await page.mouse.up();
    await expect.poll(position).not.toBe(beforeSpaceDrag);
    await expect(page.getByLabel('Zoom level')).toHaveText('100%');
  } finally { await page.keyboard.up('Space'); }
  await expect(canvas()).not.toHaveAttribute('data-space-pan', 'true');
  const panned = await position();
  await page.mouse.down();
  await page.mouse.move(pane.x + 110, pane.y + 225, { steps: 5 });
  await page.mouse.up();
  assert.equal(await position(), panned);
  assert.equal((await view()).revision, revisionBeforePan);

  const hand = tools.getByRole('button', { name: 'Pan canvas', exact: true });
  await hand.press('Space');
  await expect(hand).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(pane.x + 180, pane.y + 150);
  await page.mouse.wheel(47, 63);
  await expect.poll(position).not.toBe(panned);
  await expect(page.getByLabel('Zoom level')).toHaveText('100%');
  await hand.press('Escape');
  await expect(hand).toHaveAttribute('aria-pressed', 'false');
  await expect(canvas()).not.toHaveAttribute('data-space-pan', 'true');
  await tools.getByRole('button', { name: 'Reset view', exact: true }).click();
  const bounds = await canvas().locator('.react-flow__node').boundingBox();
  assert(bounds);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, -900);
  await expect(canvas().getByLabel('Note text')).toBeVisible();
  await expect(page.locator('.plain-workbench')).toHaveCount(0);
  await page.getByLabel('Note text').press('Tab');
  await expect(menu('New node')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset view', exact: true }).click();
  await clickCanvas(260, 160);
  await page.keyboard.press('Tab');
  await expect(menu('New node')).toBeVisible();
  const objectMenu = menu('New node');
  const nodeChoices = objectMenu.getByRole('menuitem');
  const names = await nodeChoices.locator('.command-label').allTextContents();
  const compareNames = new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare;
  assert.deepEqual(names, [...names].sort(compareNames));
  assert.ok(names.length > 2 && names.every(name => !/^Add\b/i.test(name)));
  const first = await nodeChoices.first().boundingBox();
  const next = await nodeChoices.nth(1).boundingBox();
  assert.ok(first && next && next.x === first.x && next.y > first.y);
  const columns = objectMenu.locator('.command-group, .template-commands');
  await expect(columns).toHaveCount(2);
  await expect(objectMenu.getByRole('group', { name: 'Recents' })).toHaveCount(0);
  const list = columns.first();
  await expect(list).toHaveCSS('scrollbar-width', 'none');
  await list.hover();
  await page.mouse.wheel(0, 900);
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  const searchQuery = objectMenu.getByRole('textbox', { name: 'Search objects' });
  await expect(searchQuery).toHaveCSS('opacity', '0');
  await expect(objectMenu).toHaveCSS('scrollbar-width', 'none');
  await page.keyboard.type('gall');
  await expect(searchQuery).toHaveValue('gall');
  await expect(searchQuery).toHaveCSS('opacity', '1');
  await expect(searchQuery).toHaveCSS('border-top-width', '0px');
  await expect(searchQuery).toHaveCSS('outline-width', '0px');
  await expect(objectMenu.getByRole('menuitem')).toHaveCount(1);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await expect(searchQuery).toHaveCSS('opacity', '0');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('gallery');
  await expect(objectMenu.getByRole('menuitem')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await view()).space.nodes.length).toBe(2);
  await expect(map.locator('.minimap-node')).toHaveCount(2);
  await expect(map.locator('.minimap-node[data-selected=true]')).toHaveCount(1);

  const afterPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await tools.getByRole('button', { name: 'Fit all', exact: true }).click();
  await afterPaint();
  const fitted = await position();
  await tools.getByRole('button', { name: 'Reset view', exact: true }).click();
  await expect(page.getByLabel('Zoom level')).toHaveText('100%');
  await clickCanvas(40, 240);
  const unfitted = await position();
  assert.notEqual(unfitted, fitted);

  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await afterPaint();
  assert.equal(await position(), unfitted);

  await page.keyboard.press('Space');
  await page.waitForTimeout(420);
  await page.keyboard.press('Space');
  await afterPaint();
  assert.equal(await position(), unfitted);

  await page.keyboard.press('Escape');
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect.poll(position).toBe(fitted);

  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  const originalZoom = await page.getByLabel('Zoom level').textContent();
  assert.notEqual(originalZoom, '100%');
  await openSettings(page, 'Keyboard');
  const hotkey = page.getByRole('button', { name: 'Change shortcut for New node in Space' });
  await hotkey.click();
  const recording = page.getByRole('button', { name: 'Set shortcut for New node in Space' });
  await recording.press('Control+n');
  await expect(page.getByRole('alert').filter({ hasText: 'Ctrl+N is assigned' })).toBeVisible();
  await recording.press('Control+k');
  await expect(page.getByText('Ctrl+K', { exact: true })).toBeVisible();
  const back = page.getByRole('button', { name: 'Back', exact: true });
  await page.locator('.settings-content').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(back).toBeInViewport();
  await back.click();
  await expect(page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Workspace', exact: true }))
    .toHaveAttribute('aria-current', 'page');
  await back.click();
  await expect(page.getByLabel('Zoom level')).toHaveText(originalZoom);
  await chromeCommand(page, 'File', 'Documentation');
  await expect(page.getByRole('heading', { name: 'Documentation', exact: true })).toBeVisible();
  await page.locator('.documentation-scroll').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(back).toBeInViewport();
  await back.click();
  await expect(canvas()).toBeVisible();
  await expect(page.getByLabel('Zoom level')).toHaveText(originalZoom);
  await clickCanvas(300, 180);
  await page.keyboard.press('Tab');
  await expect(menu('New node')).toHaveCount(0);
  await clickCanvas(300, 180);
  await page.keyboard.press('Control+k');
  await expect(menu('New node')).toBeVisible();
  await page.keyboard.press('Escape');

  await app.evaluate(() => globalThis.forgeQualification.showForge());
  const shown = await nativeWindow();
  assert(shown.visible && shown.tray);
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = () => new Promise(resolve => { globalThis.completeImportPicker = resolve; });
  });
  await clickCanvas(24, 24, 'right');
  await menu('Space actions').getByRole('menuitem', { name: 'Import files', exact: true }).click();
  await expect.poll(() => app.evaluate(() => typeof globalThis.completeImportPicker)).toBe('function');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await expect.poll(nativeWindow).toEqual({ ...shown, visible: false });
  await app.evaluate((_electron, file) => {
    globalThis.completeImportPicker({ canceled: false, filePaths: [file] });
  }, source);
  await expect.poll(async () => (await view()).space.nodes.some(node => node.content.kind === 'asset')).toBe(true);
  const popup = await openTrayMenu();
  const status = popup.getByRole('status');
  const openForge = popup.getByRole('menuitem', { name: 'Open Forge' });
  const quitForge = popup.getByRole('menuitem', { name: 'Quit Forge' });
  await expect(status).toHaveText('Forge is running');
  assert.equal(await background(status), await background(page.locator('.window-caption')));
  assert.equal(await background(status.locator('.tray-status-dot')), 'rgb(54, 199, 107)');
  assert.equal(await popup.evaluate(() => typeof window.forge), 'undefined');
  await expect(openForge).toBeFocused();
  await expect(popup.locator('#root')).toHaveCSS('border-width', '0px');
  await expect(openForge).toHaveCSS('outline-style', 'none');
  await expect(openForge).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await popup.screenshot({ path: path.join(run, 'tray-menu.png') });
  await popup.keyboard.press('ArrowDown');
  await expect(quitForge).toBeFocused();
  await popup.keyboard.press('Escape');
  await expect.poll(nativeTrayMenu).toMatchObject({ visible: false });
  await expect.poll(nativeWindow).toEqual({ ...shown, visible: false });
  await openTrayMenu('left');
  await expect.poll(nativeWindow).toEqual({ ...shown, visible: false });
  await expect(openForge).toBeFocused();
  await popup.keyboard.press('Enter');
  await expect.poll(nativeTrayMenu).toMatchObject({ visible: false });
  assert.deepEqual(await nativeWindow(), shown);
  await expect(page.getByText('Import.txt', { exact: true }).first()).toBeVisible();
  const imported = operationNotice(page, 'Import', 'success');
  await expect(imported).toHaveText('Import done');
  await expect(imported.getByRole('button')).toHaveCount(0);
  assert.deepEqual(await imported.evaluate(node => {
    const style = getComputedStyle(node);
    return [style.borderWidth, style.animationName, getComputedStyle(node.querySelector('strong')).color];
  }), ['0px', 'notice-life', 'rgb(36, 100, 57)']);
  await expect.poll(() => imported.evaluate(node => getComputedStyle(node).opacity)).toBe('1');
  const bodyBounds = await page.locator('.app-body').boundingBox();
  const noticeBounds = await imported.boundingBox();
  assert(bodyBounds && noticeBounds && Math.abs(noticeBounds.y - bodyBounds.y - 14) < .5 && noticeBounds.height <= 32, JSON.stringify({ bodyBounds, noticeBounds }));
  assert(Math.abs(bodyBounds.x + bodyBounds.width - noticeBounds.x - noticeBounds.width - 18) < .5);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const snapshot = await app.evaluate(async ({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html'));
    const bitmap = await main.webContents.capturePage(undefined, { stayAwake: true });
    return bitmap.toPNG().toString('base64');
  });
  await writeFile(path.join(run, 'workspace.png'), Buffer.from(snapshot, 'base64'));
  await expectNoticeDetail(page, 'Import', 'success', 'Imported 1 of 1 files.');
  await expect(imported).toHaveCount(0, { timeout: 6500 });

  const quit = once(app.process(), 'exit');
  await openTrayMenu();
  await quitForge.click();
  const [code] = await quit;
  assert.equal(code, 0);
  app = await launch();
  page = await app.firstWindow();
  await openSettings(page, 'Keyboard');
  await expect(page.getByText('Ctrl+K', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reset shortcuts', exact: true }).click();
  await expect(page.getByText('Tab', { exact: true })).toBeVisible();
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    outcome: 'PASS', tray: true, customTrayMenu: true, trayKeyboardDismissal: true, importContinuedHidden: true, quit: true, minimap: true,
    rightClick: true, zoomIntoCard: true, doubleSpaceFitsAll: true, spacesInNote: true, hotkeysPersisted: true,
    backFromSettingsAndDocumentation: true, fullTabHover: true, dataLinksInView: true,
    darkTitleAndTabStrip: true, topRightCompactNotice: true, importDetails: true,
  }));
  console.log('Space navigation PASS:', run);
} finally {
  if (app.process().exitCode === null) await app.close();
}
