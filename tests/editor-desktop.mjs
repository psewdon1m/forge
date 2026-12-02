import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, isolateClipboard } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'editor-canvas-'));
const profile = path.join(run, 'Profile');
const title = 'Editor canvas qualification';
const button = (area, name) => area.getByRole('button', { name, exact: true });
const api = (page, method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
function value(reply) {
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}
const view = page => api(page, 'view').then(value);
const canvasOf = (view, id) => JSON.parse(view.space.nodes.find(node => node.id === id).content.payload).canvas;

async function launch() {
  const app = await _electron.launch({ executablePath, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
  } });
  await isolateClipboard(app);
  return app;
}

let targetId;
let savedCanvas;
let app = await launch();
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  const choose = files => app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
  }, files);
  const filenames = ['Red.png', 'Blue.jpg', 'Unsupported.webp'];
  const files = filenames.map(name => path.join(run, name));
  const samples = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    return ['png', 'jpeg', 'webp'].map((type, index) => {
      canvas.width = index === 1 ? 2048 : 64;
      canvas.height = index === 1 ? 1280 : 40;
      ctx.fillStyle = ['rgb(255 0 0 / 0.5)', 'blue', 'green'][index];
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/' + type).split(',')[1];
    });
  });
  await Promise.all(files.map((file, index) => writeFile(file, Buffer.from(samples[index], 'base64'))));
  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill(title);
  await button(page, 'Create project').click();
  await choose(files);
  await button(page, 'Import files').click();
  await expect.poll(async () => (await view(page)).space.nodes.length).toBe(3);
  await chromeCommand(page, 'Add object', 'Add Pipeline');
  await chromeCommand(page, 'Add object', 'Add Palette');
  await button(page, 'Fit all').click();
  const initial = await view(page);
  const projectId = initial.space.projectId;
  targetId = initial.space.nodes.find(node => node.content.typeId === 'forge.pipeline').id;
  const palette = initial.space.nodes.find(node => node.content.typeId === 'forge.palette');
  const [png, jpeg, webp] = filenames.map(name => initial.space.nodes.find(n => n.content.asset?.name === name));
  const space = page.getByLabel('Space canvas', { exact: true });
  const card = space.locator(`.react-flow__node[data-id="${targetId}"]`);
  const preview = card.locator('.asset-card-preview');
  await expect(card.locator('.react-flow__handle.target')).toHaveCount(3);
  await expect(card.locator('.react-flow__handle.source')).toHaveCount(2);
  await expect(preview).toHaveCount(0);

  const apply = async change => api(page, 'apply', {
    projectId, operationId: randomUUID(), baseRevision: (await view(page)).revision, change,
  });
  const invalid = await apply({
    kind: 'connect', id: randomUUID(), source: { nodeId: webp.id, portId: 'images' },
    target: { nodeId: targetId, portId: 'images' },
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, 'LINK_INCOMPATIBLE');
  const startingCanvas = canvasOf(initial, targetId);
  assert.equal(startingCanvas.lines.length, 1);
  assert.equal(startingCanvas.lines[0].from, startingCanvas.elements.find(item => item.kind === 'import').id);
  assert.equal(startingCanvas.lines[0].to, startingCanvas.elements.find(item => item.kind === 'export').id);
  assert.equal(startingCanvas.lines[0].sourcePort, 'image');
  const collision = await apply({
    kind: 'editEditorCanvas', id: targetId,
    document: { ...startingCanvas, elements: [...startingCanvas.elements, { ...startingCanvas.elements[0], id: randomUUID() }] },
  });
  assert.equal(collision.ok, false);

  async function link(source, destination) {
    await chromeCommand(page, 'View', 'Data Links…');
    const panel = page.getByRole('region', { name: 'Data Links' });
    await panel.getByLabel('Source port').selectOption(source);
    await panel.getByLabel('Target port').selectOption(destination);
    await button(panel, 'Connect').click();
    await button(panel, 'Close links').click();
  }
  await link(png.id + ':file', targetId + ':images');
  await link(targetId + ':image', palette.id + ':images');
  const outputLink = (await view(page)).space.links.find(item => item.source.nodeId === targetId);
  const output = () => api(page, 'linkedAssets', {
    projectId, targetId: palette.id, linkId: outputLink.id, offset: 0, limit: 2,
  }).then(value);
  assert.deepEqual((await output()).items, [png.content.asset]);
  await expect(preview).toBeVisible();
  const readAlpha = image => image.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3];
  });
  await expect.poll(() => readAlpha(preview)).toBe(128);
  await card.press('Enter');
  const canvas = page.getByLabel('Pipeline canvas', { exact: true });
  const node = name => canvas.getByRole('group', { name, exact: true });
  const current = async () => canvasOf(await view(page), targetId);
  await expect(node('Import')).toContainText('Red.png');
  await expect(node('Export')).toContainText('Red.png');
  await expect(canvas.getByRole('group', { name: 'Pipeline minimap' })).toBeVisible();

  const edge = canvas.locator('.react-flow__edge-path');
  await expect(edge).toHaveCount(1);
  await expect(node('Export').locator('.react-flow__handle.target')).toHaveAttribute('data-connected', 'true');
  const [viewport, importBox, exportBox] = await Promise.all([
    canvas.boundingBox(), node('Import').boundingBox(), node('Export').boundingBox(),
  ]);
  assert(viewport && importBox && exportBox);
  assert.ok(Math.abs((importBox.x + exportBox.x + exportBox.width) / 2 - (viewport.x + viewport.width / 2)) <= 2);
  assert.ok(Math.abs(importBox.y + importBox.height / 2 - (viewport.y + viewport.height / 2)) <= 2);
  assert.ok(Math.abs(importBox.y - exportBox.y) <= 2);
  assert.ok(exportBox.x - (importBox.x + importBox.width) > importBox.width);
  for (const name of ['Import', 'Export']) {
    const layout = await node(name).evaluate(element => {
      const card = element.querySelector('.editor-endpoint');
      const body = card.querySelector('.card-body').getBoundingClientRect();
      const port = card.querySelector('.react-flow__handle').getBoundingClientRect();
      const box = card.getBoundingClientRect();
      return { width: card.offsetWidth, height: card.offsetHeight, textClearance: port.top - body.bottom,
        bottomClearance: box.bottom - port.bottom };
    });
    assert.ok(layout.width >= 232 && layout.height >= 84, name + ' has room for the filename and port');
    assert.ok(layout.textClearance > 0 && layout.bottomClearance > 0, name + ' port sits below the filename');
  }
  const point = await edge.evaluate(path => {
    const style = getComputedStyle(path);
    if (style.stroke === 'none' || parseFloat(style.strokeWidth) === 0 || style.visibility !== 'visible') return;
    const length = path.getTotalLength();
    if (length < 100) return;
    const { x, y } = path.getPointAtLength(length / 2).matrixTransform(path.getScreenCTM());
    return { x, y };
  });
  assert(point, 'The image edge is drawn on the Editor canvas');
  await page.keyboard.down('Control');
  await page.mouse.click(point.x, point.y);
  await page.keyboard.up('Control');
  await expect(edge).toHaveCount(0);
  await expect.poll(async () => (await output()).total).toBe(0);

  async function drag(source, target) {
    const [from, to] = await Promise.all([source.boundingBox(), target.boundingBox()]);
    assert(from && to);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 5 });
    await page.mouse.up();
  }
  const wire = () => drag(node('Import').locator('.react-flow__handle.source[data-handleid="image"]'), node('Export').locator('.react-flow__handle.target'));
  await wire();
  await expect.poll(async () => (await current()).lines.length).toBe(1);
  await expect(edge).toHaveCount(1);
  await expect(node('Export')).toContainText('Red.png');
  assert.deepEqual((await output()).items, [png.content.asset]);

  await canvas.focus();
  await page.keyboard.press('Tab');
  let menu = page.getByRole('menu', { name: 'New node' });
  await expect(menu.getByRole('menuitem', { name: 'Import', exact: true })).toBeDisabled();
  await expect(menu.getByRole('menuitem', { name: 'Export', exact: true })).toBeDisabled();
  await menu.getByRole('menuitem', { name: 'Note', exact: true }).click();
  const field = canvas.getByRole('textbox', { name: 'Note text' });
  await field.fill('Keep the original color');
  await field.press('Escape');
  await expect(node('Note')).toContainText('Keep the original color');
  await expect(node('Note').locator('.react-flow__handle')).toHaveCount(0);

  await node('Export').getByText('Export', { exact: true }).click();
  await page.keyboard.press('Delete');
  await expect(node('Export')).toHaveCount(0);
  await expect.poll(async () => (await output()).total).toBe(0);
  await expect(button(page, 'Undo')).toBeEnabled();
  await page.keyboard.press('Control+z');
  await expect(node('Export')).toHaveCount(1);
  await expect.poll(async () => (await output()).total).toBe(1);
  await expect(button(page, 'Redo')).toBeEnabled();
  await page.keyboard.press('Control+Shift+z');
  await expect(node('Export')).toHaveCount(0);
  await chromeCommand(page, 'New node', 'Export');
  await expect(node('Export')).toHaveCount(1);
  await expect.poll(async () => (await current()).lines.length).toBe(0);
  await wire();
  await expect.poll(async () => (await output()).total).toBe(1);
  await button(page, 'Back').click();
  await expect(preview).toBeVisible();
  const previousSrc = await preview.getAttribute('src');
  await link(jpeg.id + ':file', targetId + ':images');
  assert.equal((await view(page)).space.links.filter(item => item.target.nodeId === targetId).length, 1);
  assert.deepEqual((await output()).items, [jpeg.content.asset]);
  await expect(preview).not.toHaveAttribute('src', previousSrc);
  await expect(preview).toBeVisible();

  await card.press('Enter');
  await button(canvas, 'Reset view').click();
  const beforeViewer = await current();
  const surface = await canvas.boundingBox();
  assert(surface);
  const occupiedBottom = Math.max(...beforeViewer.elements.map(item => item.position.y + item.height));
  const emptyY = occupiedBottom + 48;
  assert.ok(emptyY < surface.height - 40, 'The new View must start in empty canvas space');
  await page.mouse.click(surface.x + 224, surface.y + emptyY);
  await page.keyboard.press('Tab');
  await canvas.getByRole('menuitem', { name: 'Viewer', exact: true }).click();
  const viewer = node('Viewer');
  const original = viewer.locator('.comparison-stage img');
  const port = (name, direction) => node(name).locator('.react-flow__handle.' + direction + '[data-handleid="image"]');
  await expect(original).toHaveCount(0);
  await button(canvas, 'Fit all').click();
  await drag(port('Import', 'source'), port('Viewer', 'target'));
  await expect.poll(async () => {
    const graph = await current();
    const importId = graph.elements.find(item => item.kind === 'import')?.id;
    const viewId = graph.elements.find(item => item.kind === 'view')?.id;
    return graph.lines.some(line => line.from === importId && line.to === viewId);
  }).toBe(true);
  await expect(original).toHaveAttribute('src', /^forge-image:/, { timeout: 15_000 });
  await expect.poll(() => original.evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([2048, 1280]);

  const snap = button(canvas, 'Snap to grid');
  const settings = await snap.getAttribute('aria-pressed');
  if (settings === 'true') await snap.click();
  await expect(snap).toHaveAttribute('aria-pressed', 'false');
  const resize = viewer.getByRole('button', { name: 'Resize Viewer', exact: true });
  const viewItem = async () => (await current()).elements.find(item => item.kind === 'view');
  const before = await viewItem();
  const grip = await resize.boundingBox();
  assert(grip);
  const zoom = await canvas.locator('.react-flow__viewport').evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a);
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 41 * zoom, y + 21 * zoom, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await viewItem()).width).toBe(before.width + 41);
  await expect.poll(async () => (await viewItem()).height).toBe(before.height + 21);
  await snap.click();
  await expect(snap).toHaveAttribute('aria-pressed', 'true');
  await resize.press('ArrowRight');
  await expect.poll(async () => {
    const item = await viewItem();
    return (item.position.x + item.width) % 16;
  }).toBe(0);
  await resize.press('ArrowDown');
  await expect.poll(async () => {
    const item = await viewItem();
    return (item.position.y + item.height) % 16;
  }).toBe(0);
  assert.deepEqual(await original.evaluate(image => {
    const body = image.closest('.comparison-stage');
    return [getComputedStyle(body).padding, image.offsetWidth <= body.clientWidth && image.offsetHeight <= body.clientHeight,
      image.offsetWidth === body.clientWidth || image.offsetHeight === body.clientHeight, getComputedStyle(image).objectFit];
  }), ['0px', true, true, 'contain']);

  await drag(port('Viewer', 'source'), port('Export', 'target'));
  await expect.poll(async () => {
    const { elements, lines } = await current();
    const kind = id => elements.find(item => item.id === id)?.kind;
    return lines.map(item => [kind(item.from), kind(item.to)]);
  }).toEqual([['import', 'view'], ['view', 'export']]);
  assert.deepEqual((await output()).items, [jpeg.content.asset]);

  const connected = await current();
  const firstView = await viewItem();
  const secondView = { ...firstView, id: randomUUID() };
  const thirdView = { ...firstView, id: randomUUID() };
  const inputLink = connected.lines[0];
  const cycle = await apply({ kind: 'editEditorCanvas', id: targetId, document: {
    ...connected,
    elements: [...connected.elements, secondView, thirdView],
    lines: [
      { ...inputLink, from: thirdView.id },
      { ...inputLink, id: randomUUID(), from: firstView.id, to: secondView.id },
      { ...inputLink, id: randomUUID(), from: secondView.id, to: thirdView.id },
      connected.lines[1],
    ],
  } });
  assert.equal(cycle.ok, false);
  assert.match(cycle.error.message, /cycle/i);
  await node('Import').getByText('Import', { exact: true }).click();
  await page.keyboard.press('Delete');
  await expect(original).toHaveCount(0);
  await expect.poll(async () => (await output()).total).toBe(0);
  await button(page, 'Undo').click();
  await expect(node('Import')).toHaveCount(1);
  await expect(original).toBeVisible();
  await expect.poll(() => original.evaluate(image => image.naturalWidth)).toBe(2048);
  await button(page, 'Back').click();
  await expect(preview).toBeVisible();
  savedCanvas = await current();
  assert.deepEqual(savedCanvas.elements.map(element => element.kind).sort(), ['export', 'import', 'note', 'view']);
  assert.equal(savedCanvas.lines.length, 2);
} finally {
  await app.close();
}

app = await launch();
try {
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await button(page, title).click();
  await expect.poll(async () => canvasOf(await view(page), targetId)).toEqual(savedCanvas);
  await expect(button(page, 'Import files')).toBeEnabled();
  await button(page, 'Fit all').click();
  await page.getByLabel('Space canvas', { exact: true }).locator(`.react-flow__node[data-id="${targetId}"]`).press('Enter');
  await expect(page.getByLabel('Pipeline canvas').getByRole('group', { name: 'Export', exact: true })).toContainText('Blue.jpg');
  await expect.poll(() => page.locator(':is(.editor-view-body,.comparison-stage) img').evaluate(image => image.naturalWidth)).toBe(2048);
} finally {
  await app.close();
}
console.log('Editor canvas PASS:', run);
