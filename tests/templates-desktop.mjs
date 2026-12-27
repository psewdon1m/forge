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
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).showInactive());
  page = await app.firstWindow();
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
  await area.hover({ position: { x: 850, y: 530 } });
  await page.keyboard.press('Tab');
  const menu = page.getByRole('menu', { name: 'New node' });
  await expect(item(menu, other)).toHaveCount(0);
  await menu.getByLabel('Search objects').fill(group);
  const entry = item(menu, group);
  await expect(entry.getByRole('img', { name: 'Template fit all' })).toBeVisible();
  await entry.click();
}
async function openPipeline() {
  await expect(button(page, 'New node')).toBeEnabled();
  const node = await pipeline();
  await openSpaceNode(page, canvas('Space').locator('[data-id="' + node.id + '"]'));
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
  const items = await call('listTemplates');
  assert.equal(items.find(item => item.canvas === 'space').files, 1);
  assert.deepEqual(items.find(item => item.canvas === 'pipeline').components, ['sam3']);
  await app.close();
  await launch();
  await create('Destination project');
  assert.notEqual((await view()).space.projectId, original.space.projectId);
  await insert('Space', spaceName, pipelineName);
  const notice = page.getByRole('dialog', { name: 'Template inserted' });
  await expect(notice).toContainText('Note 0');
  await button(notice, 'Done').click();
  const copied = (await view()).space;
  assert.equal(copied.nodes.length, 3);
  assert.equal(copied.links.length, 1);
  assert(copied.nodes.some(node => node.id === copied.links[0].source.nodeId));
  assert(copied.nodes.some(node => node.id === copied.links[0].target.nodeId));
  assert.equal(copied.groups[0].color, 'teal');
  assert.deepEqual(copied.groups[0].frame.size, frame.size);
  assert.notEqual(copied.groups[0].id, groupId);
  assert.notDeepEqual(copied.groups[0].frame.position, frame.position);
  assert.deepEqual(copied.nodes.find(node => node.content.asset).content.asset, reference.asset);
  assert.equal(copied.nodes.find(node => node.label === 'Note 0').content.text, 'Текст 0');
  assert(copied.nodes.every(node => !notes.some(note => note.id === node.id)));
  await chromeCommand(page, 'Edit', 'Undo');
  await expect.poll(async () => (await view()).space.nodes.length).toBe(0);
  await chromeCommand(page, 'Edit', 'Redo');
  await expect.poll(async () => (await view()).space.nodes.length).toBe(3);
  await chromeCommand(page, 'New node', 'Pipeline');
  await openPipeline();
  await insert('Pipeline', pipelineName, spaceName);
  await expect(notice).toContainText('Image in');
  await button(notice, 'SAM 3 · Settings').click();
  await expect(page.getByRole('region', { name: 'Object masks from text and points' })).toBeVisible();
  await button(page, 'Back').click();
  const saved = await graph();
  assert.equal(saved.groups.length, 1);
  assert.equal(saved.lines.length, 2);
  const mask = saved.elements.find(item => item.kind === 'selectObject');
  assert.deepEqual(mask.component, select.component);
  assert.notEqual(mask.id, select.id);
  assert(saved.lines.some(link => link.from === mask.id && link.to === saved.elements.find(item => item.kind === 'view').id));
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
