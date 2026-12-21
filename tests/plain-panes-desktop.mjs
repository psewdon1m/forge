import { chromeCommand, operationNotice, expectNoticeDetail } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'plain-panes-'));
const project = path.join(run, 'Comparison desk');
const app = await _electron.launch({ executablePath, args: [root], timeout: 25_000, env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });

try {
  await app.evaluate(({ dialog }, locations) => {
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project],
    });
  }, { parent: run, project: project });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12_000);
  const button = (group, name) => group.getByRole('button', { name, exact: true });
  const api = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const val = result => { assert.equal(result.ok, true, JSON.stringify(result.error)); return result.value; };
  const view = () => api('view').then(val);
  const edit = async change => {
    const current = await view();
    return val(await api('apply', { projectId: current.space.projectId, baseRevision: current.revision, operationId: randomUUID(), change }));
  };
  const add = async (type, label, data, x) => {
    const id = randomUUID();
    await edit({ kind: 'add', node: { id, label, position: { x, y: 96 },
      content: { kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(data) } } });
    return id;
  };
  const resize = async (width, height = 840) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
  };
  const canvasCard = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const back = () => button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back');
  const canvas = page.getByLabel('Space canvas', { exact: true });
  const camera = () => canvas.locator('.react-flow__viewport').evaluate(element => element.style.transform);
  const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const fillsContent = locator => locator.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const content = element.closest('.plain-content');
    return bounds.height > 0 &&
      Math.abs(bounds.bottom - content.getBoundingClientRect().bottom + parseFloat(getComputedStyle(content).paddingBottom)) <= 1;
  });
  const wheelOver = async (target, distance, modifier) => {
    const position = await target.boundingBox();
    assert.ok(position);
    await page.mouse.move(position.x + position.width / 2, position.y + position.height / 2);
    if (modifier) await page.keyboard.down(modifier);
    try { await page.mouse.wheel(0, distance); }
    finally { if (modifier) await page.keyboard.up(modifier); }
  };
  const wheelOnHeader = (distance, modifier) => wheelOver(back(), distance, modifier);
  const fit = () => button(page, 'Fit all').click();
  const leaveAndCheckView = async leave => {
    const before = await camera();
    await leave();
    await expect(canvas).toBeVisible();
    await nextPaint();
    await expect.poll(camera).toBe(before);
  };
  const open = async (id, name) => {
    const card = canvasCard(id);
    await fit();
    await button(page, 'Zoom out').click();
    await card.press('Enter');
    const pane = page.getByRole('region', { name, exact: true }).and(page.locator('.plain-workbench'));
    const currentPath = page.getByRole('navigation', { name: 'Workspace path' }).locator('[aria-current="page"]');
    await expect(currentPath).toHaveText(name);
    await expect(pane).toBeFocused();
    await expect(back()).toBeVisible();
    await expect(page.getByLabel('Open beside', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Shown panel', exact: true })).toHaveCount(0);
    await expect(page.locator('.plain-workbench')).toHaveCount(1);
    await expect(page.locator('.statusbar')).toHaveCount(0);
    const [buttonBounds, headingBounds, contentBounds] = await Promise.all([
      back().boundingBox(), currentPath.boundingBox(), pane.locator('.plain-content').boundingBox(),
    ]);
    assert.ok(buttonBounds && headingBounds && contentBounds);
    assert.ok(buttonBounds.x < headingBounds.x && buttonBounds.y + buttonBounds.height <= contentBounds.y);
    assert.ok(Math.abs(buttonBounds.y + buttonBounds.height / 2 - headingBounds.y - headingBounds.height / 2) <= 1);
    assert.ok(Math.abs(contentBounds.y + contentBounds.height - await page.evaluate(() => window.innerHeight)) <= 1);
    return pane;
  };

  await resize(1440);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Comparison desk');
  await button(page, 'Create project').click();
  await expect(page.getByRole('heading', { name: 'Comparison desk', exact: true })).toBeVisible();
  const research = await add('research', 'Lighting evidence', { sources: [], citations: [], conclusions: [] }, 64);
  const dataset = await add('dataset', 'Measurements', { columns: [{ name: 'Lamp', kind: 'string' }, { name: 'Exposure', kind: 'number' }],
    rows: Array.from({ length: 55 }, (_, index) => ({ id: randomUUID(), cells: [`${index < 40 ? 'alpha' : 'beta'}-${index + 1}`, String(index + 1)] })) }, 350);
  const site = await add('site', 'Reference site', { reference: null }, 640);
  const galleryA = await add('gallery', 'Selected plates', { items: [] }, 924);
  const galleryB = await add('gallery', 'Other plates', { items: [] }, 3200);
  await edit({ kind: 'editResearch', id: research, action: { kind: 'manual', sourceId: null, title: 'Field observation', text: 'Original fixture exposure.' } });
  const oldSource = JSON.parse((await view()).space.nodes.find(node => node.id === research).content.payload).sources[0];
  await edit({ kind: 'editResearch', id: research, action: { kind: 'manual', sourceId: oldSource.id, title: 'Field observation', text: 'Revised fixture exposure.' } });

  await chromeCommand(page, 'File', 'Projects');
  await button(page, 'Open project').click();
  const researchPane = await open(research, 'Lighting evidence');
  const wide = await researchPane.boundingBox();
  assert.ok(wide && wide.width === 1440 && wide.height > 420);
  await researchPane.getByLabel('Saved source version').selectOption(oldSource.activeRevision);
  await expect(researchPane.getByLabel('Saved source text')).toHaveValue('Original fixture exposure.');
  await button(researchPane, 'Add manual source').click();
  await researchPane.getByLabel('Source title').fill('Second study');
  const researchDraft = researchPane.getByRole('textbox', { name: 'Source text', exact: true });
  await researchDraft.fill('Draft kept when the window resizes.');
  await wheelOnHeader(120, 'AltLeft');
  await expectNoticeDetail(page, 'Leave editor', 'warning', 'Save or discard changes in Lighting evidence before leaving.');
  await resize(760, 700);
  await expect(researchDraft).toHaveValue('Draft kept when the window resizes.');
  const narrow = await researchPane.boundingBox();
  assert.ok(narrow && narrow.width === 760 && narrow.height > 350);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 760);
  const originalBackBounds = await back().boundingBox();
  await researchPane.locator('.plain-content').evaluate(node => { node.scrollTop = node.scrollHeight; });
  assert.deepEqual(await back().boundingBox(), originalBackBounds);
  await button(researchPane, 'Save source version').click();
  await expect(researchPane.getByRole('textbox', { name: 'Source title', exact: true })).toHaveCount(0);
  await leaveAndCheckView(() => back().click());
  await expect(canvasCard(research)).toBeFocused();

  const datasetPane = await open(dataset, 'Measurements');
  const rows = datasetPane.getByRole('grid', { name: 'Dataset cells', exact: true });
  const rowsBounds = await rows.boundingBox();
  assert.ok(rowsBounds);
  await page.mouse.move(rowsBounds.x + rowsBounds.width / 2, rowsBounds.y + 80);
  await page.mouse.wheel(0, 150);
  await expect.poll(() => rows.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(datasetPane).toBeVisible();
  await rows.press('Control+End');
  await expect(datasetPane.getByLabel('Selected cell')).toHaveText('B56');
  await rows.press('F2');
  const datasetDraft = datasetPane.getByLabel('Edit B56');
  await datasetDraft.fill('26.75');
  await back().click();
  await expectNoticeDetail(page, 'Leave editor', 'warning', 'Save or discard changes in Measurements before leaving.');
  await expect(datasetDraft).toHaveValue('26.75');

  await resize(1440);
  await expect(datasetDraft).toHaveValue('26.75');
  await datasetDraft.press('Enter');
  await expect(datasetDraft).toHaveCount(0);
  const state = await view();
  const materials = JSON.parse(state.space.nodes.find(node => node.id === research).content.payload);
  const table = JSON.parse(state.space.nodes.find(node => node.id === dataset).content.payload);
  assert.ok(materials.sources.some(source => source.versions[0].title === 'Second study'));
  assert.equal(table.workbook.sheets[0].rows[54].cells[1], '26.75');
  await leaveAndCheckView(() => back().press('Escape'));
  await expect(canvasCard(dataset)).toBeFocused();

  const sitePanel = await open(site, 'Reference site');
  await expect(sitePanel).toBeVisible();
  await sitePanel.getByLabel('HTTPS address').fill('https://127.0.0.1:1/');
  await button(sitePanel, 'Open address').click();
  const native = () => app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const browser = window.contentView.children.find(item => item.webContents && item.webContents !== window.webContents);
    return browser ? { visible: browser.getVisible(), bounds: browser.getBounds() } : null;
  });
  await expect.poll(native).toMatchObject({ visible: true });
  const siteBounds = (await native()).bounds;
  const siteHeader = await page.locator('.project-chrome').boundingBox();
  assert.ok(siteHeader && siteBounds.y >= siteHeader.y + siteHeader.height);
  assert.ok(siteBounds.x >= 0 && siteBounds.width > 1200 && siteBounds.x + siteBounds.width <= 1440);
  assert.ok(Math.abs(siteBounds.y + siteBounds.height - await page.evaluate(() => window.innerHeight)) <= 1);
  await resize(760, 700);
  await expect.poll(async () => {
    const view = await native();
    return view?.visible && view.bounds.width > 600 && view.bounds.x + view.bounds.width <= 760;
  }).toBe(true);
  await button(page, 'File').click();
  await expect.poll(native).toMatchObject({ visible: false });
  await page.keyboard.press('Escape');
  await expect.poll(native).toMatchObject({ visible: true });
  await wheelOnHeader(120);
  await nextPaint();
  await expect(sitePanel).toBeVisible();
  await wheelOnHeader(-120, 'AltLeft');
  await wheelOnHeader(120, 'AltRight');
  await wheelOnHeader(120, 'Control');
  await nextPaint();
  await expect(sitePanel).toBeVisible();
  await leaveAndCheckView(() => wheelOnHeader(120, 'AltLeft'));
  await expect.poll(async () => Boolean((await native())?.visible)).toBe(false);
  await expect(canvasCard(site)).toBeFocused();

  const nativeSite = await open(site, 'Reference site');
  await nativeSite.getByLabel('HTTPS address').fill('https://127.0.0.1:1/');
  await button(nativeSite, 'Open address').click();
  await expect.poll(native).toMatchObject({ visible: true });
  await leaveAndCheckView(() => app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const site = window.contentView.children.find(item => item.webContents && item.webContents !== window.webContents);
    site.webContents.focus();
    site.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    site.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  }));
  await expect.poll(async () => Boolean((await native())?.visible)).toBe(false);
  await expect(canvasCard(site)).toBeFocused();

  await resize(1440);
  const plate = path.join(run, 'plate.png');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const context = canvas.getContext('2d');
    context.fillStyle = '#365754';
    context.fillRect(0, 0, 16, 16);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await writeFile(plate, Buffer.from(png, 'base64'));
  const galleryPane = await open(galleryA, 'Selected plates');
  const zone = galleryPane.getByRole('region', { name: 'Gallery media', exact: true });
  const bounds = await zone.boundingBox();
  assert.ok(bounds);
  const point = { x: Math.floor(bounds.x + 18), y: Math.floor(bounds.y + 26) };
  const cdp = await page.context().newCDPSession(page);
  try {
    const data = { items: [], files: [plate], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...point, data });
    await expect(operationNotice(page, 'Import', 'success')).toBeVisible();
  } finally { await cdp.detach(); }
  const afterDrop = await view();
  const items = id => JSON.parse(afterDrop.space.nodes.find(node => node.id === id).content.payload).items;
  assert.equal(items(galleryA).length, 1);
  assert.equal(items(galleryB).length, 0);
  await button(galleryPane, 'Open image plate.png').click();
  const fullImage = page.getByRole('dialog', { name: 'plate.png', exact: true });
  await expect(fullImage).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(fullImage).toHaveCount(0);
  await expect(galleryPane).toBeVisible();
  const galleryContent = galleryPane.locator('.plain-content');
  await expect.poll(() => galleryContent.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
  await wheelOver(galleryContent, 120);
  await expect.poll(() => galleryContent.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(galleryPane).toBeVisible();
  await leaveAndCheckView(() => wheelOver(galleryContent, 120, 'AltLeft'));
  await fit();
  await expect(canvasCard(galleryB)).toBeInViewport();
  await open(galleryA, 'Selected plates');
  await leaveAndCheckView(() => chromeCommand(page, 'View', 'Space'));
  await open(galleryA, 'Selected plates');
  await chromeCommand(page, 'File', 'Settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await button(page.locator('.command-actions'), 'Back').click();
  await expect(page.locator('.plain-workbench')).toBeVisible();
  await leaveAndCheckView(() => button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click());
  await open(galleryA, 'Selected plates');
  await page.evaluate(() => document.activeElement.blur());
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  await leaveAndCheckView(() => page.keyboard.press('Escape'));
  await expect(page.getByLabel('Space status', { exact: true })).toBeVisible();

  await chromeCommand(page, 'New node', 'Framework');
  const layout = (await view()).space.nodes.find(node => node.content.typeId === 'forge.layout');
  assert.ok(layout);
  const layoutPane = await open(layout.id, 'Framework');
  await expect.poll(() => fillsContent(layoutPane.locator('.layout-frame-view'))).toBe(true);
  await back().click();
  await chromeCommand(page, 'New node', 'Calendar');
  const calendar = (await view()).space.nodes.find(node => node.content.typeId === 'forge.calendar');
  assert.ok(calendar);
  const calendarPane = await open(calendar.id, 'Calendar');
  const monthGrid = calendarPane.locator('.calendar-grid');
  await expect.poll(() => fillsContent(monthGrid)).toBe(true);
  await page.clock.setFixedTime(new Date(2026, 10, 10, 12));
  await button(calendarPane, 'Today').click();
  await expect(monthGrid.locator(':scope > *')).toHaveCount(30);
  await expect(monthGrid.locator('.calendar-day').first()).toHaveCSS('grid-column-start', '7');
  await button(calendarPane, 'Next month').click();
  await expect(monthGrid.locator(':scope > *')).toHaveCount(31);
  await expect(monthGrid.locator('.calendar-day').first()).toHaveCSS('grid-column-start', '2');

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({ outcome: 'PASS', wide, narrow,
    commonHeader: true, fixedBack: true, onePane: true, draftSurvivedResize: true, protectedClosingDirtyPanel: true,
    keyboardFocus: true, siteViewScopedAndHidden: true, siteBounds, galleryDropTargeted: true,
    escapeFromNativeSite: true, escapeFromDocumentBody: true, escapeRespectsGalleryViewer: true, escapeKeepsDirtyDraft: true,
    leftAltWheelExitAndNormalScrolling: true, viewportRestoredOnBackEscapeWheelAndMenu: true, viewportRestoredAfterSettings: true }, null, 2) + '\n');
  console.log('Plain layout, navigation and Site bounds PASS. Evidence: ' + run);
} finally { await app.close(); }
