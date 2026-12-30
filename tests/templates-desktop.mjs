import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { chromeCommand, isolateClipboard, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'templates-'));
const profile = path.join(run, 'Profile');
const file = path.join(run, 'source.txt');
await writeFile(file, Buffer.alloc(9 * 1024 * 1024, 65));
const spaceName = 'Space with assets';
const pipelineName = 'Object mask';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const item = (scope, name) => scope.getByRole('menuitem', { name, exact: true });
let app, page;

async function launch() {
  app = await _electron.launch({ executablePath: electron, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile } });
  await isolateClipboard(app);
  page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(window => {
    window.webContents.setBackgroundThrottling(false);
    window.showInactive();
  });
  await window.dispose();
  page.setDefaultTimeout(12_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  page.on('pageerror', error => console.error(error.message));
}

async function call(method, input) {
  const result = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  assert(result.ok, JSON.stringify(result.error));
  return result.value;
}
const view = () => call('view', { renderEditorOutputs: false });
const choose = filePath => app.evaluate(({ dialog }, chosen) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
}, filePath);
const apply = async change => {
  const current = await view();
  return call('apply', { projectId: current.space.projectId, baseRevision: current.revision, operationId: randomUUID(), change });
};
const canvas = name => page.getByLabel(name + ' canvas', { exact: true });
const pipeline = async () => (await view()).space.nodes.find(node => node.content.typeId === 'forge.pipeline');
const graph = async () => JSON.parse((await pipeline()).content.payload).canvas;

async function create(name) {
  await choose(run);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill(name);
  await button(page, 'Create project').click();
  await expect(button(page, 'Import files')).toBeEnabled();
}
async function save(name, group) {
  await button(canvas(name), 'Fit all').click();
  await canvas(name).getByText(group, { exact: true }).click({ button: 'right' });
  await item(page, 'Save as template').click();
  const dialog = page.getByRole('dialog', { name: 'Save as template' });
  await expect(dialog.getByLabel('Template name')).toHaveValue(group);
  await button(dialog, 'Save').click();
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
}
async function insert(name, group, other) {
  const area = canvas(name);
  await area.focus();
  const menu = page.getByRole('menu', { name: 'New node' });
  const bounds = await area.boundingBox();
  assert(bounds);
  await area.hover({ position: { x: bounds.width - 12, y: bounds.height - 12 } });
  await page.keyboard.press('Tab');
  await expect(item(menu, other)).toHaveCount(0);
  const library = menu.getByRole('group', { name: 'Templates' });
  await expect(library).toBeVisible();
  const recent = menu.getByRole('group', { name: 'Recents' });
  const recentName = name === 'Space' ? 'Pipeline' : 'Auto Mask';
  await expect(item(recent, 'Recent: ' + recentName)).toBeVisible();
  await expect(recent.getByRole('menuitem')).toHaveCount(1);
  const commands = menu.locator('.command-group');
  await expect(commands).toHaveCSS('scrollbar-width', 'none');
  await expect(library).toHaveCSS('scrollbar-width', 'none');
  const history = await recent.boundingBox();
  const [nodes, sidebar, popup] = await Promise.all([commands, library, menu].map(target => target.boundingBox()));
  assert(nodes && sidebar && popup && history);
  assert(history.x + history.width <= nodes.x && history.y === nodes.y && history.height === nodes.height);
  assert.equal(history.width, nodes.width);
  assert.equal(nodes.width, sidebar.width);
  assert(sidebar.x >= nodes.x + nodes.width && sidebar.y === nodes.y);
  assert.equal(sidebar.height, nodes.height);
  assert(popup.x + popup.width <= bounds.x + bounds.width && popup.y + popup.height <= bounds.y + bounds.height);
  await page.keyboard.press('Home');
  await expect(item(recent, 'Recent: ' + recentName)).toBeFocused();
  await expect(recent.locator('button:focus-visible')).toHaveCSS('outline-offset', '-2px');
  const last = commands.getByRole('menuitem').last();
  await last.press('ArrowRight');
  await expect(item(library, group)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(commands.locator('button:focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await area.hover({ position: { x: 850, y: 530 } });
  await page.keyboard.press('Tab');
  await menu.getByLabel('Search objects').fill(group);
  await expect(recent).toHaveCount(0);
  const entry = item(menu, group);
  await expect(entry.getByRole('img', { name: 'Template fit all' })).toBeVisible();
  const point = { x: bounds.x + 163, y: bounds.y + 643 };
  const expected = await area.locator('.react-flow__viewport').evaluate((viewport, point) => {
    const matrix = new DOMMatrix(getComputedStyle(viewport).transform);
    const bounds = viewport.closest('.canvas').getBoundingClientRect();
    return { x: (point.x - bounds.x - matrix.e) / matrix.a, y: (point.y - bounds.y - matrix.f) / matrix.d };
  }, point);
  await entry.hover({ position: { x: 20, y: 100 } });
  const source = await entry.boundingBox();
  await page.mouse.move(source.x + 24, source.y + 100);
  await page.mouse.down();
  await page.mouse.move(point.x, point.y, { steps: 8 });
  const preview = area.locator('.canvas-item-preview');
  await expect(preview.locator('.space-drag-surface')).toHaveCSS('animation-name', 'space-pick-up');
  const geometry = (await call('listTemplates')).find(item => item.name === group).preview;
  await expect(preview.locator('[data-node-id]')).toHaveCount(geometry.nodes.length);
  await expect(preview.locator('.minimap-edge')).toHaveCount(geometry.links.length);
  await expect(preview.locator('.minimap-group')).toHaveCount(1);
  const box = await preview.boundingBox();
  assert.equal(box.x, point.x);
  assert.equal(box.y, point.y);
  assert.equal(box.width, geometry.groups[0].width);
  assert.equal(box.height, geometry.groups[0].height);
  await expect.poll(() => area.evaluate((canvas, point) => {
    const target = document.elementFromPoint(point.x, point.y);
    return canvas.contains(target) && target.matches('.react-flow__pane');
  }, point)).toBe(true);
  await page.mouse.up();
  return expected;
}
async function openPipeline() {
  await expect(button(page, 'New node')).toBeEnabled();
  const node = await pipeline();
  const card = canvas('Space').locator('[data-id="' + node.id + '"]');
  await expect(card).toBeVisible();
  await openSpaceNode(page, card);
  await expect(canvas('Pipeline')).toBeVisible();
}

try {
  await launch();
  await create('Source project');
  assert.deepEqual(await call('listTemplates'), []);
  const original = await view();
  await choose(file);
  const imported = await call('importAssets', { projectId: original.space.projectId, baseRevision: original.revision,
    operationId: randomUUID(), position: { x: 420, y: 120 } });
  const reference = imported.items[0];
  assert(reference.asset, JSON.stringify(reference));
  const notes = [0, 1, 2].map(index => ({ id: randomUUID(), label: 'Note ' + index, color: 'blue',
    position: { x: 80, y: 120 + 160 * index }, size: { width: 240, height: 100 },
    content: { kind: 'note', text: 'Текст ' + index } }));
  for (const node of notes) await apply({ kind: 'add', node });
  for (const target of notes.slice(1)) await apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: notes[0].id, portId: 'text' }, target: { nodeId: target.id, portId: 'text' } });
  const groupId = randomUUID();
  const frame = { position: { x: 40, y: 60 }, size: { width: 720, height: 355 } };
  await apply({ kind: 'groupSelection', id: groupId, ids: [notes[0].id, notes[1].id, reference.nodeId], frame });
  await apply({ kind: 'renameGroup', id: groupId, label: spaceName });
  await apply({ kind: 'setSpaceColors', ids: [groupId], color: 'teal' });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await save('Space', spaceName);
  await unlink(file);
  await chromeCommand(page, 'New node', 'Pipeline');
  const editor = await pipeline();
  const document = await graph();
  const select = { kind: 'selectObject', id: randomUUID(), position: { x: 450, y: 360 }, height: 500, width: 328,
    text: '', component: { kind: 'selectObject', prompt: 'blue car', points: [{ x: .25, y: .4, include: true }], candidate: 1 } };
  const viewNode = { kind: 'view', id: randomUUID(), position: { x: 860, y: 360 }, height: 236, width: 360, text: '' };
  const line = (from, to, sourcePort) => ({ from, to, id: randomUUID(), route: 'orthogonal', text: '', sourcePort });
  document.elements.push(select, viewNode);
  document.lines.push(line(document.elements[0].id, select.id, 'image'), line(select.id, viewNode.id, 'image'));
  document.groups = [{ id: randomUUID(), members: [select.id, viewNode.id], label: pipelineName, color: 'blue',
    frame: { position: { x: 410, y: 320 }, size: { width: 860, height: 580 } } }];
  await apply({ kind: 'editEditorCanvas', id: editor.id, document });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await openPipeline();
  await save('Pipeline', pipelineName);
  await chromeCommand(page, 'New node', 'Auto Mask');
  await expect.poll(async () => (await graph()).elements.some(node => node.kind === 'autoMask')).toBe(true);
  const items = await call('listTemplates');
  assert.equal(items.find(item => item.canvas === 'space').files, 1);
  assert.deepEqual(items.find(item => item.canvas === 'pipeline').components, ['sam3']);
  await app.close();
  await launch();
  await create('Destination project');
  assert.notEqual((await view()).space.projectId, original.space.projectId);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const spacePosition = await insert('Space', spaceName, pipelineName);
  const notice = page.getByRole('dialog', { name: 'Template inserted' });
  await expect(notice).toContainText('Note 0', { timeout: 15_000 });
  await button(notice, 'Done').click();
  const copied = (await view()).space;
  assert.equal(copied.nodes.length, 3);
  assert.equal(copied.links.length, 1);
  assert(copied.nodes.some(node => node.id === copied.links[0].source.nodeId));
  assert(copied.nodes.some(node => node.id === copied.links[0].target.nodeId));
  assert.equal(copied.groups[0].color, 'teal');
  assert.deepEqual(copied.groups[0].frame.size, frame.size);
  assert.notEqual(copied.groups[0].id, groupId);
  assert.deepEqual(copied.groups[0].frame.position, spacePosition);
  assert.deepEqual(copied.nodes.find(node => node.content.asset).content.asset, reference.asset);
  assert.equal(copied.nodes.find(node => node.label === 'Note 0').content.text, 'Текст 0');
  assert(copied.nodes.every(node => !notes.some(note => note.id === node.id)));
  await chromeCommand(page, 'Edit', 'Undo');
  await expect.poll(async () => (await view()).space.nodes.length).toBe(0);
  await chromeCommand(page, 'Edit', 'Redo');
  await expect.poll(async () => (await view()).space.nodes.length).toBe(3);
  await chromeCommand(page, 'New node', 'Pipeline');
  await openPipeline();
  const pipelinePosition = await insert('Pipeline', pipelineName, spaceName);
  await expect(notice).toContainText('Image in', { timeout: 15_000 });
  await button(notice, 'SAM 3 · Settings').click();
  await expect(page.getByRole('region', { name: 'Object masks from text and points' })).toBeVisible();
  await button(page, 'Back').click();
  const saved = await graph();
  assert.equal(saved.groups.length, 1);
  assert.deepEqual(saved.groups[0].frame.position, pipelinePosition);
  assert.equal(saved.lines.length, 2);
  const mask = saved.elements.find(item => item.kind === 'selectObject');
  assert.deepEqual(mask.component, select.component);
  assert.notEqual(mask.id, select.id);
  assert(saved.lines.some(link => link.from === mask.id && link.to === saved.elements.find(item => item.kind === 'view').id));
  await button(page, 'Back').click();
  const recents = page.getByRole('group', { name: 'Recents' });
  for (const name of ['Gallery', 'Color', 'Calendar', 'Terminal']) {
    await chromeCommand(page, 'New node', name);
  }
  await button(page, 'New node').click();
  await expect(recents.getByRole('menuitem')).toHaveText(['Terminal', 'Calendar', 'Color', 'Gallery']);
  await page.keyboard.press('Escape');
  const space = canvas('Space');
  await button(space, 'Reset view').click();
  const area = await space.boundingBox();
  const start = { x: area.x + 1260, y: area.y + 450 };
  await page.mouse.dblclick(start.x, start.y);
  const recentColor = item(recents, 'Recent: Color');
  await recentColor.hover();
  await page.mouse.down();
  await page.mouse.move(area.x + 900, area.y - 10, { steps: 4 });
  await page.mouse.up();
  await expect(recentColor).toBeVisible();
  const colors = async () => (await view()).space.nodes.filter(node => node.content.typeId === 'forge.color');
  assert.equal((await colors()).length, 1);
  await recentColor.hover();
  await page.mouse.down();
  await expect.poll(() => recentColor.evaluate(button => button.hasPointerCapture(1))).toBe(true);
  await page.mouse.move(area.x + 940, area.y + 560, { steps: 5 });
  const swatch = space.locator('.canvas-item-preview .card');
  await expect(swatch).toBeVisible();
  await expect(space.locator('.space-drag-surface')).toHaveCSS('animation-name', 'space-pick-up');
  const surface = space.locator('.space-drag-surface');
  // Record the drag target before the idle timer clears it, even on a slow frame.
  await surface.evaluate(item => {
    const observer = new MutationObserver(() => {
      if (!item.style.transform) return;
      const matrix = new DOMMatrix(item.style.transform);
      if (matrix.m13 < -.1 && matrix.m23 < 0 && matrix.m34 < 0) {
        item.dataset.tilted = 'true';
        observer.disconnect();
      }
    });
    observer.observe(item, { attributes: true, attributeFilter: ['style'] });
  });
  await page.mouse.move(area.x + 1110, area.y + 630);
  await page.mouse.move(area.x + 940, area.y + 560, { steps: 8 });
  await expect(surface).toHaveAttribute('data-tilted', 'true');
  await expect(surface).toHaveCSS('transform', 'none');
  await expect(surface).toHaveCSS('translate', 'none');
  const previewSize = await swatch.boundingBox();
  await page.mouse.up();
  await expect.poll(async () => (await colors()).length).toBe(2);
  const color = (await colors()).at(-1);
  assert.deepEqual(color.position, { x: 940, y: 560 });
  await expect(space.locator('[data-id="' + color.id + '"]')).toHaveCSS('translate', 'none');
  const placed = space.locator('[data-id="' + color.id + '"] .card');
  await expect(placed).toBeVisible();
  const actualSize = await placed.boundingBox();
  assert.ok(Math.abs(previewSize.width - actualSize.width) < .01);
  assert.ok(Math.abs(previewSize.height - actualSize.height) < .01);
  await button(space, 'Snap to grid').click();
  await expect(button(space, 'Snap to grid')).toHaveAttribute('aria-pressed', 'false');
  await button(page, 'Zoom in').click();
  await expect.poll(() => space.locator('.react-flow__viewport').evaluate(item =>
    new DOMMatrix(getComputedStyle(item).transform).a)).toBeGreaterThan(1);
  const card = space.locator('[data-id="' + color.id + '"]');
  const header = card.locator('.card-head');
  await header.hover();
  const before = await card.boundingBox();
  const handle = await header.boundingBox();
  const grab = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  const drop = { x: area.x + 815, y: area.y + 470 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(drop.x, drop.y, { steps: 7 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await card.boundingBox()).x - before.x - (drop.x - grab.x))).toBeLessThan(1);
  assert.ok(Math.abs((await card.boundingBox()).y - before.y - (drop.y - grab.y)) < 1);
  await button(space, 'Snap to grid').click();
  await button(page, 'New node').click();
  await expect(recents.getByRole('menuitem')).toHaveText(['Color', 'Terminal', 'Calendar', 'Gallery']);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1000, height: 570 });
  await button(page, 'New node').click();
  const menu = page.getByRole('menu', { name: 'New node' });
  const list = menu.locator('.command-group');
  await expect(menu.locator('.node-pages')).toHaveCount(0);
  await list.hover();
  await page.mouse.wheel(0, 3000);
  await expect(item(menu, 'Zebra Monitor')).toBeInViewport();
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  assert(await menu.evaluate(element => element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth));
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 900 });
  await chromeCommand(page, 'File', 'Templates');
  await button(page, 'Space').click();
  for (const name of [spaceName, pipelineName]) {
    if (name === pipelineName) await button(page, 'Pipeline').click();
    await button(page, 'Delete ' + name).click();
    await button(page.getByRole('dialog', { name: 'Delete template' }), 'Delete').click();
    await expect(button(page, 'Delete ' + name)).toHaveCount(0);
  }
  assert.deepEqual(await call('listTemplates'), []);
  assert.equal((await view()).space.groups.length, 1);
  assert.equal((await graph()).groups.length, 1);
  await chromeCommand(page, 'File', 'Settings');
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  await search.fill('View template logs');
  await search.press('Enter');
  await button(page, 'View template logs').click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:templates');
  await expect.poll(async () => (await call('logsPage', { before: null, query: 'component:templates' })).rows.length).toBe(6);
  const events = (await call('logsPage', { before: null, query: 'component:templates' })).rows;
  assert.deepEqual(events.map(row => row.summary).sort(), [
    'Delete Pipeline template', 'Delete Space template', 'Insert Pipeline template', 'Insert Space template',
    'Save Pipeline template', 'Save Space template',
  ]);
  assert(events.every(row => row.outcome === 'success' && !JSON.stringify(row).includes(spaceName) &&
    !JSON.stringify(row).includes(pipelineName) && !JSON.stringify(row).includes('source.txt')));
  console.log('PASS: Space and Pipeline templates, restart, cross-project assets, links, settings, SAM 3, undo and deletion.');
} finally {
  await app?.close();
}
