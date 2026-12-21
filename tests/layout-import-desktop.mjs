import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'layout-import-'));
const directory = path.join(run, 'Layout imports');
const profile = path.join(run, 'Profile');
const output = path.join(run, 'Exports');
await mkdir(output);
const fixture = name => path.join(run, name);
const names = ['single.png', 'batch.svg', 'batch.tiff', 'chooser.svg', 'chooser.png', 'drop.png', 'rejected.txt'];
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="purple"/></svg>';

function tiffFixture() {
  const short = 3, long = 4;
  const pixelOffset = 140;
  const tags = [[256, long, 1, 2], [257, long, 1, 2], [258, short, 3, 134], [259, short, 1, 1], [262, short, 1, 2],
    [273, long, 1, pixelOffset], [277, short, 1, 3], [278, long, 1, 2], [279, long, 1, 12], [284, short, 1, 1]];
  const bytes = Buffer.alloc(pixelOffset + 12, 0);
  bytes.write('II');
  bytes.writeUInt16LE(42, 2);
  bytes.writeUInt32LE(8, 4);
  bytes.writeUInt16LE(tags.length, 8);
  for (const [index, [tag, kind, count, value]] of tags.entries()) {
    const offset = 10 + index * 12;
    bytes.writeUInt16LE(tag, offset);
    bytes.writeUInt16LE(kind, offset + 2);
    bytes.writeUInt32LE(count, offset + 4);
    bytes.writeUInt32LE(value, offset + 8);
  }
  for (let index = 0; index < 3; index++) bytes.writeUInt16LE(8, 134 + index * 2);
  bytes.fill(143, pixelOffset);
  return bytes;
}

async function launch() {
  return _electron.launch({ executablePath, args: [root], timeout: 30_000,
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile } });
}

let app = await launch();
let page;
async function attach() {
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  const window = await app.browserWindow(page);
  await window.evaluate(current => {
    current.showInactive();
    current.webContents.setBackgroundThrottling(false);
  });
  await window.dispose();
}
const choose = files => app.evaluate(({ dialog }, filePaths) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
}, files);
const api = async (method, input) => {
  const result = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  assert.ok(result.ok, JSON.stringify(result.error));
  return result.value;
};
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const pane = () => page.locator('.layout-plain');
const manager = () => pane().getByRole('complementary', { name: 'Import Manager' });
const images = () => page.getByLabel('Artboards', { exact: true }).locator('image');

try {
  await attach();
  const pngs = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 80;
    canvas.height = 40;
    const ctx = canvas.getContext('2d');
    return ['#c46a35', '#35c483', '#35c483'].map(color => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL().split(',')[1];
    });
  });
  await Promise.all(names.map(name => writeFile(fixture(name), name.endsWith('.png') ? Buffer.from(pngs.shift(), 'base64') :
    name.endsWith('.svg') ? svg.replace('purple', name === 'batch.svg' ? 'purple' : 'green') :
      name.endsWith('.tiff') ? tiffFixture() : 'This file is outside Layout image formats.')));
  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Layout imports');
  await button(page, 'Create project').click();

  const { projectId } = (await api('view')).space;
  const apply = async change => api('apply', { projectId, change, baseRevision: (await api('view')).revision, operationId: randomUUID() });
  const portal = async (type, label, payload, x) => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label, position: { x, y: 100 }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
    } } });
    return id;
  };
  await choose(names.slice(0, 3).map(fixture));
  await button(page, 'Import files').click();
  await expect.poll(async () => (await api('view')).space.nodes.length).toBe(3);
  const imported = (await api('view')).space.nodes;
  const single = imported.find(node => node.content.asset.name === 'single.png');
  const batch = await portal('gallery', 'Image batch', {
    items: imported.filter(node => node.id !== single.id).map(({ content: { asset: { assetId, versionId } } }) => ({ assetId, versionId })),
  }, 420);
  const frame = { id: randomUUID(), name: 'Artwork', x: 0, y: 0, width: 960, height: 600, fill: '#ffffff', items: [] };
  const watched = path.join(directory, 'Incoming');
  await mkdir(watched);
  const folder = await portal('directory', 'Incoming', { folder: ['Incoming'] }, 420);
  const layout = await portal('layout', 'Layout', { config: { canvas: JSON.stringify([frame]) } }, 700);
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links', exact: true });
  const sourcePort = links.getByLabel('Source port');
  const targetPort = links.getByLabel('Target port');
  const layoutPort = layout + ':files';
  const vector = imported.find(node => node.content.asset.name === 'batch.svg');
  await sourcePort.selectOption(vector.id + ':file');
  await expect(targetPort.locator('option[value="' + layoutPort + '"]')).toHaveCount(1);
  const connect = async (from, out) => {
    await sourcePort.selectOption(from + ':' + out);
    await targetPort.selectOption(layoutPort);
    await button(links, 'Connect').click();
    await expect.poll(async () => (await api('view')).space.links.some(link => link.source.nodeId === from && link.target.nodeId === layout))
      .toBe(true);
  };
  await connect(single.id, 'file');
  await connect(batch, 'images');
  await connect(folder, 'files');
  await button(links, 'Close links').click();

  const card = () => page.locator(`.react-flow__node[data-id="${layout}"]`);
  const cardPreview = () => card().getByRole('img', { name: 'Framework canvas preview', exact: true });
  const openLayout = async () => {
    await button(page, 'Fit all').click();
    await card().locator('.card-head').dblclick();
    await expect(pane()).toBeVisible();
  };
  const fromInputs = () => manager().getByRole('region', { name: 'From inputs' });
  const local = () => manager().getByRole('region', { name: 'Imported' });
  const stored = async () => JSON.parse((await api('view')).space.nodes.find(node => node.id === layout).content.payload);
  const boardCenter = () => page.getByLabel('Artboards', { exact: true }).locator('.layout-artboard-outline').evaluate(outline => {
    const bounds = outline.getBoundingClientRect();
    return { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
  });

  await openLayout();
  const world = () => pane().locator('.layout-world');
  await expect(manager()).toBeHidden();
  await button(pane(), 'Show Import Manager').click();
  for (const name of names.slice(0, 3)) await expect(fromInputs().getByText(name, { exact: true })).toBeVisible();
  await writeFile(path.join(watched, 'incoming.svg'), svg);
  await expect(fromInputs().getByText('Incoming/incoming.svg', { exact: true })).toBeVisible();
  await fromInputs().getByTitle('Place batch.svg').click();
  const center = await boardCenter();
  await page.mouse.click(center.x - 45, center.y - 20);
  await expect(images().first()).toHaveAttribute('href', /^data:image\/svg\+xml;base64,/);
  await fromInputs().getByTitle('Place batch.tiff').click();
  await page.mouse.click(center.x - 50, center.y + 35);
  await expect(images().nth(1)).toHaveAttribute('href', /^data:image\/png;base64,/);

  await choose([fixture('chooser.svg'), fixture('chooser.png')]);
  await button(manager(), 'Import images…').click();
  for (const name of names.slice(3, 5)) await expect(local().getByText(name, { exact: true })).toBeVisible();
  await expect(images()).toHaveCount(4);
  await expect(button(manager(), 'BiRefNet v2')).toHaveCount(0);
  await expect(button(local(), 'Auto Mask chooser.png')).toBeVisible();

  const cdp = await page.context().newCDPSession(page);
  try {
    const { x, y } = await boardCenter();
    const data = { items: [], files: [fixture('drop.png'), fixture('rejected.txt')], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: x + 30, y: y + 30, data });
  } finally { await cdp.detach(); }
  await expect(local().getByText('drop.png', { exact: true })).toBeVisible();
  await expect(local().getByText('rejected.txt', { exact: true })).toHaveCount(0);
  await expect(images()).toHaveCount(5);
  await expect.poll(async () => JSON.parse((await stored()).config.canvas)[0].items.length).toBe(5);
  assert.equal((await stored()).layoutImports.length, 3);
  assert.equal((await api('view')).space.nodes.length, 6, 'direct import belongs to Layout without extra Space cards');

  const panel = name => pane().getByRole('complementary', { name, exact: true });
  const panelScroll = { Layers: '.layout-frame-list', Properties: '.layout-property-scroll',
    'Export Manager': '.layout-export-jobs', 'Import Manager': '.layout-import-catalog' };
  const moved = { Layers: 'right', Properties: 'left', 'Export Manager': 'left', 'Import Manager': 'left' };
  await button(pane(), 'Show Export Manager').click();
  for (const [name, side] of Object.entries(moved)) {
    await button(panel(name), `Move ${name} to ${side}`).click();
    await expect(panel(name)).toHaveAttribute('data-side', side);
    await expect(panel(name).locator(panelScroll[name])).toHaveCSS('scrollbar-width', 'none');
  }
  async function dockGeometry() {
    const { canvas, docks } = await pane().evaluate(workspace => {
      const rect = element => {
        const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
        return { left, top, right, bottom, width, height, side: element.dataset.side };
      };
      return { canvas: rect(workspace.querySelector('.layout-visible-area')),
        docks: [...workspace.querySelectorAll('.layout-dock-panel:not([hidden])')].map(rect) };
    });
    assert.equal(docks.length, 4);
    assert.ok(canvas.width > 200);
    for (const [index, dock] of docks.entries()) {
      assert.ok(dock.width > 100 && dock.height > 80);
      assert.ok(dock.side === 'left' ? dock.right <= canvas.left + 1 : dock.left >= canvas.right - 1);
      assert.ok(docks.slice(index + 1).every(other => dock.right <= other.left + 1 || dock.left >= other.right - 1 ||
        dock.bottom <= other.top + 1 || dock.top >= other.bottom - 1), 'visible panels must have separate areas');
    }
    return docks;
  }
  await dockGeometry();
  const window = await app.browserWindow(page);
  const size = await window.evaluate(current => {
    const original = current.getContentSize();
    current.setContentSize(900, 720);
    return original;
  });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(900);
  const compact = (await dockGeometry()).filter(dock => dock.side === 'left');
  assert.equal(new Set(compact.map(dock => dock.left)).size, 1);
  await window.evaluate((current, [width, height]) => current.setContentSize(width, height), size);
  await window.dispose();
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(size[0]);
  await button(pane(), 'Show Workspace settings').click();
  panelScroll['Workspace settings'] = '.layout-property-scroll';
  for (const name of ['Layers', 'Properties', 'Export Manager', 'Workspace settings']) {
    await button(panel(name), `Place ${name} on canvas`).click();
    await expect(panel(name)).toHaveAttribute('data-floating', 'true');
    await expect(panel(name)).toHaveAttribute('data-anchor', 'canvas');
    const scrollingArea = panel(name).locator(panelScroll[name]);
    await expect(scrollingArea).toHaveCSS('scrollbar-width', 'none');
    if (name === 'Workspace settings') {
      await scrollingArea.evaluate(element => { element.style.maxHeight = '120px'; });
      assert.ok(await scrollingArea.evaluate(element => element.scrollHeight > element.clientHeight));
      const box = await scrollingArea.boundingBox();
      const view = await world().getAttribute('transform');
      await page.mouse.move(box.x + box.width - 12, box.y + box.height / 2);
      await page.mouse.wheel(0, 250);
      await expect.poll(() => scrollingArea.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      await expect(world()).toHaveAttribute('transform', view);
    }
    await button(panel(name), `Dock ${name} to ${moved[name] ?? 'right'}`).click();
    await expect(panel(name)).toHaveAttribute('data-floating', 'false');
  }
  await button(panel('Workspace settings'), 'Close Workspace settings').click();
  await button(panel('Properties'), 'Close Properties').click();
  await expect(panel('Properties')).toBeHidden();
  await expect(panel('Export Manager')).toBeVisible();
  await expect(panel('Import Manager')).toBeVisible();
  await expect.poll(async () => JSON.parse((await stored()).config.panels)).toEqual({
    layers: { side: 'right', open: true }, properties: { side: 'left', open: false },
    export: { side: 'left', open: true }, import: { side: 'left', open: true }, workspace: { side: 'right', open: false },
  });
  const placeImport = button(panel('Import Manager'), 'Place Import Manager on canvas');
  await expect(async () => {
    await page.mouse.move(0, 0);
    await placeImport.hover({ timeout: 2500 });
    await expect(page.getByRole('tooltip')).toContainText('it moves and scales with the artwork', { timeout: 2300 });
  }).toPass({ timeout: 7500 });
  await placeImport.click();
  await expect(panel('Import Manager')).toHaveAttribute('data-floating', 'true');
  await expect(panel('Import Manager')).toHaveAttribute('data-anchor', 'canvas');
  await expect(panel('Import Manager').locator(panelScroll['Import Manager'])).toHaveCSS('scrollbar-width', 'none');
  const header = panel('Import Manager').locator('.layout-panel-heading h2');
  const original = await header.boundingBox();
  const pointer = { x: original.x + 8, y: original.y + original.height / 2 };
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.down();
  await page.mouse.move(pointer.x + 120, pointer.y - 80, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await header.boundingBox()).x - original.x).toBeCloseTo(120, 0);
  const movedHeader = await header.boundingBox();
  assert.ok(Math.abs(movedHeader.y - original.y + 80) < .5, 'the header should move the floating panel');
  const savedPosition = async () => JSON.parse((await stored()).config.panels).import.floating;
  const readAnchor = () => panel('Import Manager').evaluate(element => {
    const { left, top } = element.getBoundingClientRect();
    const matrix = element.closest('.layout-stage').querySelector('.layout-world').getScreenCTM();
    const { x, y } = new DOMPoint(left, top).matrixTransform(matrix.inverse());
    return { x, y };
  });
  let anchor = await readAnchor();
  await expect.poll(async () => (await savedPosition())?.x ?? Infinity).toBeCloseTo(anchor.x, 0);
  let position = await savedPosition();
  assert.equal(position.space, 'canvas');
  const cameraZoom = () => world().evaluate(element => element.getScreenCTM().a);
  const floatingBox = () => panel('Import Manager').boundingBox();
  const dockedBox = () => panel('Layers').boundingBox();
  const zoomBefore = await cameraZoom();
  const boxBefore = await floatingBox();
  const dockedWidth = (await dockedBox()).width;
  assert.ok(Math.abs(position.size.zoom - zoomBefore) < .001);
  assert.ok(Math.abs(position.size.width - boxBefore.width) < .1 && Math.abs(position.size.height - boxBefore.height) < .1);
  async function assertPanelScale() {
    const scale = await cameraZoom() / position.size.zoom;
    const box = await floatingBox();
    assert.ok(Math.abs(box.width - position.size.width * scale) < .1, 'floating width follows the canvas zoom');
    assert.ok(Math.abs(box.height - position.size.height * scale) < .1, 'floating height follows the canvas zoom');
    assert.equal((await dockedBox()).width, dockedWidth, 'docked width stays constant');
  }
  const viewBeforeZoom = await world().getAttribute('transform');
  await button(pane(), 'Zoom in').click();
  await expect(world()).not.toHaveAttribute('transform', viewBeforeZoom);
  assert.notDeepEqual(await header.boundingBox(), movedHeader);
  await assertPanelScale();
  const viewAfterZoomIn = await world().getAttribute('transform');
  await button(pane(), 'Zoom out').click();
  await expect(world()).not.toHaveAttribute('transform', viewAfterZoomIn);
  await button(pane(), 'Zoom out').click();
  await expect.poll(cameraZoom).toBeLessThan(zoomBefore);
  await assertPanelScale();
  const zoomedAnchor = await readAnchor();
  assert.ok(Math.abs(zoomedAnchor.x - anchor.x) < .2 && Math.abs(zoomedAnchor.y - anchor.y) < .2);
  async function resizeFloating(edge, dx, dy, keepRatio = false) {
    const handle = await button(panel('Import Manager'), 'Resize Import Manager from ' + edge).boundingBox();
    const before = await floatingBox();
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    if (keepRatio) await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
    if (keepRatio) await page.keyboard.up('Shift');
    await expect.poll(async () => (await floatingBox()).width).toBeGreaterThan(before.width);
    return [before, await floatingBox()];
  }
  const [beforeResize, afterResize] = await resizeFloating('bottom right', 52, 30);
  assert.ok(Math.abs(afterResize.width - beforeResize.width - 52) < 1);
  assert.ok(Math.abs(afterResize.height - beforeResize.height - 30) < 1);
  assert.equal(afterResize.x, beforeResize.x);
  assert.equal(afterResize.y, beforeResize.y);
  const [beforeConstrained, afterConstrained] = await resizeFloating('top left', -26, -5, true);
  assert.ok(Math.abs(afterConstrained.width / afterConstrained.height - beforeConstrained.width / beforeConstrained.height) < .003);
  assert.ok(Math.abs(afterConstrained.x + afterConstrained.width - beforeConstrained.x - beforeConstrained.width) < 1);
  assert.ok(Math.abs(afterConstrained.y + afterConstrained.height - beforeConstrained.y - beforeConstrained.height) < 1);
  const expectedWidth = afterConstrained.width * position.size.zoom / await cameraZoom();
  await expect.poll(async () => (await savedPosition()).size.width).toBeCloseTo(expectedWidth, 1);
  position = await savedPosition();
  anchor = await readAnchor();
  await assertPanelScale();
  const pan = await pane().locator('.layout-visible-area').evaluate(area => {
    const { left, top, right, bottom } = area.getBoundingClientRect();
    const artboards = area.parentElement.querySelector('svg[aria-label="Artboards"]');
    // The floating panel can cover different parts of the viewport at different window sizes.
    for (let y = Math.ceil(top + 24); y < bottom - 55; y += 24) {
      for (let x = Math.ceil(left + 24); x < right - 65; x += 24) {
        if (artboards.contains(document.elementFromPoint(x, y))) return { x, y };
      }
    }
  });
  assert.ok(pan, 'expected an exposed point on the Layout canvas');
  const viewBeforePan = await world().getAttribute('transform');
  await page.mouse.move(pan.x, pan.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(pan.x + 45, pan.y + 35, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await expect(world()).not.toHaveAttribute('transform', viewBeforePan);
  const pannedAnchor = await readAnchor();
  assert.ok(Math.abs(pannedAnchor.x - anchor.x) < .2 && Math.abs(pannedAnchor.y - anchor.y) < .2);
  assert.deepEqual(await savedPosition(), position, 'camera changes must leave the saved anchor in place');
  const finalBox = await floatingBox();
  await button(panel('Import Manager'), 'Close Import Manager').click();
  await expect(panel('Import Manager')).toBeHidden();
  await button(pane(), 'Show Import Manager').click();
  assert.deepEqual(await floatingBox(), finalBox, 'reopening should retain the last position and dimensions');
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await expect(cardPreview().locator('image')).toHaveCount(5);
  await expect(cardPreview().locator('image[href^="data:image/svg+xml;base64,"]')).toHaveCount(2);
  assert.deepEqual((await stored()).output, [], 'the canvas preview must be available before rendering');

  await app.close();
  app = await launch();
  await attach();
  await choose([directory]);
  await chromeCommand(page, 'File', 'Projects');
  await button(page.getByRole('region', { name: 'Recent projects' }), 'Layout imports').click();
  await button(page, 'Fit all').click();
  await expect(cardPreview().locator('image')).toHaveCount(5);
  await openLayout();
  await expect(panel('Properties')).toBeHidden();
  await expect(panel('Import Manager')).toHaveAttribute('data-floating', 'true');
  assert.deepEqual(await savedPosition(), position, 'floating coordinates and size should survive a restart');
  await assertPanelScale();
  // Fit All can leave a canvas-anchored panel partly outside the viewport on a small window.
  await button(panel('Import Manager'), 'Dock Import Manager to left').press('Enter');
  await expect(panel('Import Manager')).toHaveAttribute('data-floating', 'false');
  await button(pane(), 'Show Properties').click();
  for (const [name, side] of Object.entries(moved)) await expect(panel(name)).toHaveAttribute('data-side', side);
  await button(panel('Export Manager'), 'Move Export Manager to right').click();
  await button(pane(), 'Hide Export Manager').click();
  await expect(panel('Export Manager')).toBeHidden();
  await expect(panel('Import Manager')).toBeVisible();
  for (const name of names.slice(3, 6)) await expect(local().getByText(name, { exact: true })).toBeVisible();
  await expect(images()).toHaveCount(5);

  await choose([output]);
  await button(pane(), 'Export frames').click();
  const popup = pane().getByRole('dialog', { name: 'Quick export' });
  await popup.getByLabel('Format').selectOption('svg');
  await button(popup, 'Choose folder and export').click();
  const read = () => readFile(path.join(output, 'Artwork.svg'), 'utf8').catch(() => '');
  await expect.poll(read, { timeout: 25_000 }).toContain('data:image/svg+xml;base64,');
  const artwork = await read();
  assert.equal([...artwork.matchAll(/href="data:image\/svg\+xml;base64,/g)].length, 2);
  assert.equal([...artwork.matchAll(/href="data:image\/png;base64,/g)].length, 3);

  await expect(button(pane(), 'Export frames')).toBeEnabled();
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  const free = { id: randomUUID(), kind: 'rectangle', name: 'Free artwork', x: -900, y: -400,
    width: 200, height: 120, fill: '#b012a3', text: '' };
  const second = { id: randomUUID(), name: 'Second frame', x: 1470, y: 600, width: 300, height: 450,
    fill: '#118244', items: [], exportEnabled: false };
  const scene = await portal('layout', 'Fit all scene', {
    config: { canvas: JSON.stringify([frame, second]), canvasLayers: JSON.stringify([free]), canvasColor: '#dddddd',
      panels: JSON.stringify({
        properties: { side: 'right', open: true, floating: { x: .55, y: .4 } },
        export: { side: 'left', open: true, floating: { x: 600, y: 120, space: 'canvas' } },
      }) },
  }, 1020);
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button(page, 'Fit all').click();
  const sceneCard = page.locator(`.react-flow__node[data-id="${scene}"]`);
  const scenePreview = sceneCard.getByRole('img', { name: 'Framework canvas preview', exact: true });
  await expect(scenePreview.locator('[data-frame-id]')).toHaveCount(3);
  await expect(scenePreview.locator('rect[fill="#b012a3"]').first()).toBeVisible();
  const [x, y, width, height] = (await scenePreview.getAttribute('viewBox')).split(' ').map(Number);
  assert.ok(x < free.x && y < free.y && x + width > second.x + second.width && y + height > second.y + second.height);
  await expect(scenePreview.locator('.layout-layer-outline, .layout-rulers')).toHaveCount(0);
  await sceneCard.locator('.card-head').dblclick();
  await expect(panel('Properties')).toHaveAttribute('data-anchor', 'canvas');
  const scenePanels = async () => {
    const node = (await api('view')).space.nodes.find(node => node.id === scene);
    return JSON.parse(JSON.parse(node.content.payload).config.panels);
  };
  await expect.poll(async () => (await scenePanels()).properties.floating.size?.zoom ?? 0).toBeGreaterThan(0);
  await expect.poll(async () => (await scenePanels()).export.floating.size?.zoom ?? 0).toBeGreaterThan(0);
  const migrated = (await scenePanels()).export.floating;
  assert.equal(migrated.x, 600);
  assert.equal(migrated.y, 120);
  const importRoutes = async () => (await api('logsPage', { before: null, query: 'component:framework' })).rows
    .filter(row => row.details?.nodeId === layout)
    .map(row => row.details.operation);
  await expect.poll(importRoutes).toEqual(expect.arrayContaining(['layoutImportPicker', 'layoutImportDrop']));
  console.log('Layout import, floating panel resize and zoom, scrolling, persistence and Space Fit all preview PASS:', run);
} finally {
  await app.close().catch(() => {});
}
