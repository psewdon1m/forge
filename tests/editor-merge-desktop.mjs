import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'editor-merge-'));
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
const page = await app.firstWindow();
page.setDefaultTimeout(15_000);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const title = 'Editor Merge qualification';

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 850 }));
  const choose = files => app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
  }, files);
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 80;
    canvas.height = 40;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(64 0 0)';
    ctx.fillRect(0, 0, 80, 40);
    return canvas.toDataURL().split(',')[1];
  });
  const file = path.join(run, 'Base.png');
  await writeFile(file, Buffer.from(base64, 'base64'));
  async function api(method, input) {
    return page.evaluate(async ([method, input]) => {
      const reply = await window.forge.project[method](input);
      if (!reply.ok) throw new Error(JSON.stringify(reply.error));
      return reply.value;
    }, [method, input]);
  }
  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill(title);
  await button(page, 'Create project').click();
  await choose([file]);
  await button(page, 'Import files').click();
  await expect.poll(async () => (await api('view')).space.nodes.length).toBe(1);
  await chromeCommand(page, 'Add object', 'Add Pipeline');
  await chromeCommand(page, 'Add object', 'Add Palette');
  await button(page, 'Fit all').click();
  const { space } = await api('view');
  const projectId = space.projectId;
  const editorId = space.nodes.find(item => item.content.typeId === 'forge.pipeline').id;
  const paletteId = space.nodes.find(item => item.content.typeId === 'forge.palette').id;
  const bg = space.nodes.find(item => item.content.kind === 'asset');
  const editor = page.getByLabel('Space canvas', { exact: true }).locator(`.react-flow__node[data-id="${editorId}"]`);
  const preview = editor.locator('.asset-card-preview');
  async function dataLink(source, target) {
    await chromeCommand(page, 'View', 'Data Links…');
    const links = page.getByRole('region', { name: 'Data Links' });
    await links.getByLabel('Source port').selectOption(source);
    await links.getByLabel('Target port').selectOption(target);
    await button(links, 'Connect').click();
    await button(links, 'Close links').click();
  }
  await dataLink(bg.id + ':file', editorId + ':images');
  await dataLink(editorId + ':image', paletteId + ':images');
  const linkId = (await api('view')).space.links.find(link => link.source.nodeId === editorId).id;
  const output = async () => (await api('linkedAssets', { projectId, targetId: paletteId, linkId, offset: 0, limit: 1 })).items[0];
  async function state() {
    const view = await api('view');
    return { revision: view.revision,
      document: JSON.parse(view.space.nodes.find(node => node.id === editorId).content.payload).canvas };
  }
  async function save(edit) {
    const { revision, document } = await state();
    await api('apply', { projectId, operationId: randomUUID(), baseRevision: revision,
      change: { kind: 'editEditorCanvas', id: editorId, document: edit(document) } });
  }

  await openSpaceNode(page, editor);
  const canvas = page.getByLabel('Pipeline canvas', { exact: true });
  const node = name => canvas.getByRole('group', { name, exact: true });
  await chromeCommand(page, 'New node', 'Merge');
  await expect(button(node('Merge'), 'Resize Merge')).toBeEnabled();
  const mergeId = (await state()).document.elements.find(item => item.kind === 'merge').id;
  await button(page, 'Back').click();
  const element = (kind, x, y, settings) => ({
    id: randomUUID(), kind, position: { x, y }, width: 320, height: 260, text: '', ...settings,
  });
  const foreground = element('background', 0, 150, { background: { mode: 'solid', color: [0, 64, 0, 255] } });
  const mask = element('background', 0, 440, { background: { mode: 'horizontal', start: [0, 0, 0, 255], end: [255, 255, 255, 255] } });
  const frame = element('frame', 450, 525, { frame: { width: 80, height: 40 } });
  const viewer = element('view', 880, 125);
  const place = { import: { x: 0, y: 15 }, merge: { x: 445, y: 130 }, export: { x: 900, y: 440 } };
  await save(document => ({
    ...document,
    elements: [...document.elements.map(item => ({ ...item, position: place[item.kind] })), foreground, mask, frame, viewer],
  }));
  await choose([path.join(run, title)]);
  await chromeCommand(page, 'File', 'Open Project…');
  await expect(button(page, 'Fit all')).toBeEnabled();
  await button(page, 'Fit all').click();
  await openSpaceNode(page, editor);
  const handle = (id, direction) => canvas.locator(`.react-flow__node[data-id="${id}"] .react-flow__handle.${direction}`);
  const input = target => node('Merge').locator(`.react-flow__handle.target[data-handleid="${target}"]`);
  const outputPort = name => node(name).locator('.react-flow__handle.source[data-handleid="image"]');
  await expect(canvas.locator(`.react-flow__node[data-id="${viewer.id}"]`)).toHaveCount(1);
  await button(canvas, 'Fit all').click();
  for (const [port, label] of [['background', 'Background'], ['foreground', 'Foreground'], ['mask', 'Mask']]) {
    await expect(node('Merge').locator('.editor-ports').getByText(label, { exact: true })).toBeVisible();
    await expect(input(port)).toHaveAttribute('aria-label', label + ' input, unconnected');
  }
  const colors = await Promise.all(['background', 'foreground', 'mask'].map(port =>
    input(port).evaluate(handle => getComputedStyle(handle).borderTopColor)));
  assert.equal(new Set(colors).size, 3);
  for (const name of ['Import', 'Background', 'Frame', 'Viewer', 'Merge']) {
    const scope = name === 'Background' ? node(name).first() : node(name);
    await expect(scope.getByText('Image out', { exact: true })).toBeVisible();
  }
  await expect(node('Export').getByText('Image in', { exact: true })).toBeVisible();
  async function connect(source, target) {
    const [from, to] = await Promise.all([source.boundingBox(), target.boundingBox()]);
    assert(from && to);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(target).toHaveAttribute('data-connected', 'true');
    await expect(button(node('Merge'), 'Resize Merge')).toBeEnabled();
  }
  await connect(handle(mask.id, 'source'), input('mask'));
  await connect(outputPort('Merge'), node('Viewer').locator('.react-flow__handle.target[data-handleid="image"]'));
  await connect(outputPort('Viewer'), node('Export').locator('.react-flow__handle.target'));
  assert.equal(await output(), undefined);
  await connect(outputPort('Import'), input('background'));
  await expect.poll(async () => (await output())?.versionId).toBe(bg.content.asset.versionId);
  await expect(node('Viewer').locator(':is(.editor-view-body,.comparison-stage) img')).toHaveClass('alpha-checker');
  await connect(handle(foreground.id, 'source'), input('foreground'));
  await expect.poll(async () => (await output())?.name).toBe('Merge.png');
  await button(page, 'Back').click();
  const pixels = image => image.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [0, canvas.width - 1].map(x => [...ctx.getImageData(x, 0, 1, 1).data]);
  });
  await expect(preview).toBeVisible();
  await expect.poll(() => pixels(preview)).toEqual([[64, 0, 0, 255], [0, 64, 0, 255]]);
  await openSpaceNode(page, editor);
  await node('Merge').getByLabel('Apply Mode', { exact: true }).selectOption('screen');
  await button(page, 'Back').click();
  await expect.poll(() => pixels(preview)).toEqual([[64, 0, 0, 255], [64, 64, 0, 255]]);
  await openSpaceNode(page, editor);
  await node('Merge').getByLabel('Operator', { exact: true }).selectOption('stencil');
  await button(page, 'Back').click();
  await expect.poll(() => pixels(preview)).toEqual([[64, 0, 0, 255], [0, 0, 0, 0]]);
  await openSpaceNode(page, editor);
  await connect(handle(foreground.id, 'source'), input('mask'));
  const incoming = (await state()).document.lines.filter(line => line.to === mergeId);
  assert.equal(incoming.length, 3);
  assert.deepEqual(incoming.filter(line => line.from === foreground.id).map(line => line.targetPort).sort(), ['foreground', 'mask']);
  await button(page, 'Back').click();
  await expect.poll(async () => (await pixels(preview)).map(pixel => pixel[3])).toEqual([209, 209]);
  await openSpaceNode(page, editor);
  const merge = node('Merge');
  const mode = merge.getByLabel('Apply Mode', { exact: true });
  const operator = merge.getByLabel('Operator', { exact: true });
  await operator.click({ modifiers: ['Control'] });
  await expect(operator).toHaveValue('over');
  await expect(mode).toHaveValue('screen');
  await mode.click({ modifiers: ['Control'] });
  await expect(mode).toHaveValue('normal');
  const blend = merge.getByRole('spinbutton', { name: 'Blend', exact: true });
  await blend.fill('0.3');
  await blend.press('Enter');
  await expect(blend).toHaveValue('0.3');
  await merge.getByRole('slider', { name: 'Blend slider', exact: true }).click({ modifiers: ['Control'] });
  await expect(blend).toHaveValue('1');
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
console.log('Editor Merge PASS:', run);
