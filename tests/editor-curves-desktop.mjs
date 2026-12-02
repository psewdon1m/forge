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
const run = await mkdtemp(path.join(parent, 'editor-curves-'));
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
const page = await app.firstWindow();
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
page.setDefaultTimeout(15_000);

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 900 }));
  const choose = files => app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
  }, files);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(64, 0, 0, 0.5)';
    ctx.fillRect(0, 0, 64, 32);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const file = path.join(run, 'Curve input.png');
  await writeFile(file, Buffer.from(png, 'base64'));
  const title = 'Editor Curves qualification';
  const api = (method, input) => page.evaluate(async ([method, input]) => {
    const reply = await window.forge.project[method](input);
    if (!reply.ok) throw new Error(JSON.stringify(reply.error));
    return reply.value;
  }, [method, input]);
  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill(title);
  await button(page, 'Create project').click();
  await choose([file]);
  await button(page, 'Import files').click();
  await expect.poll(async () => (await api('view')).space.nodes.length).toBe(1);
  await chromeCommand(page, 'Add object', 'Add Pipeline');
  await button(page, 'Fit all').click();
  const { space } = await api('view');
  const projectId = space.projectId;
  const asset = space.nodes.find(item => item.content.kind === 'asset');
  const editorId = space.nodes.find(item => item.content.typeId === 'forge.pipeline').id;
  const editor = page.getByLabel('Space canvas', { exact: true }).locator(`.react-flow__node[data-id="${editorId}"]`);
  const preview = editor.locator('.asset-card-preview');
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await links.getByLabel('Source port').selectOption(asset.id + ':file');
  await links.getByLabel('Target port').selectOption(editorId + ':images');
  await button(links, 'Connect').click();
  await button(links, 'Close links').click();
  await openSpaceNode(page, editor);
  const canvas = page.getByLabel('Pipeline canvas', { exact: true });
  const curves = canvas.getByRole('group', { name: 'Curves', exact: true });
  await chromeCommand(page, 'New node', 'Curves');
  await expect(button(curves, 'Resize Curves')).toBeEnabled();
  const view = await api('view');
  const document = JSON.parse(view.space.nodes.find(node => node.id === editorId).content.payload).canvas;
  const id = kind => document.elements.find(node => node.kind === kind).id;
  const curvesId = id('curves');
  const viewer = { id: randomUUID(), kind: 'view', position: { x: 810, y: 10 }, width: 340, height: 210, text: '' };
  const place = { import: { x: 0, y: 130 }, curves: { x: 345, y: 0 }, export: { x: 875, y: 315 } };
  const line = (from, to) => ({ id: randomUUID(), from, to, route: 'orthogonal', text: '', sourcePort: 'image' });
  await button(page, 'Back').click();
  await api('apply', { projectId, operationId: randomUUID(), baseRevision: (await api('view')).revision,
    change: { kind: 'editEditorCanvas', id: editorId, document: {
      ...document, elements: [...document.elements.map(item => ({ ...item, position: place[item.kind] })), viewer],
      lines: [line(id('import'), curvesId), line(curvesId, viewer.id), line(viewer.id, id('export'))],
    } } });
  await choose([path.join(run, title)]);
  await chromeCommand(page, 'File', 'Open Project…');
  await expect(button(page, 'Fit all')).toBeEnabled();
  await button(page, 'Fit all').click();
  const output = async () => (await api('view')).editorOutputs[editorId];
  assert.equal((await output()).versionId, asset.content.asset.versionId);
  await openSpaceNode(page, editor);
  await button(canvas, 'Fit all').click();
  const rendered = canvas.getByRole('group', { name: 'Viewer', exact: true }).locator(':is(.editor-view-body,.comparison-stage) img');
  await expect(rendered).toHaveClass('alpha-checker');
  await expect(curves.getByText('Image in', { exact: true })).toBeVisible();
  await expect(curves.getByText('Image out', { exact: true })).toBeVisible();
  const initialImage = await rendered.getAttribute('src');

  const graph = curves.locator('.curves-graph');
  const points = graph.locator('[data-point]');
  const input = curves.getByRole('spinbutton', { name: 'In', exact: true });
  const out = curves.getByRole('spinbutton', { name: 'Out', exact: true });
  const set = async (field, value) => {
    await field.fill(String(value));
    await field.press('Enter');
    await expect(button(curves, 'Resize Curves')).toBeEnabled();
  };
  await button(curves, 'Pick input color').click();
  const picker = page.getByRole('dialog', { name: 'Pick input color' });
  await button(picker, 'Sample a pixel from the input').click();
  await expect(picker).toHaveCount(0);
  await expect(points).toHaveCount(3);
  await expect(input).toHaveValue('0.251');
  await expect(out).toHaveValue('0.251');
  await set(out, .5);
  await expect(rendered).not.toHaveAttribute('src', initialImage);
  await expect.poll(async () => (await output()).name).toBe('Curves.png');
  await out.click({ modifiers: ['Control'] });
  await expect(out).toHaveValue('0.251');
  await expect.poll(async () => (await output()).versionId).toBe(asset.content.asset.versionId);
  await set(out, .5);

  const spaceField = curves.getByLabel('Color space', { exact: true });
  for (const [space, label] of [['yuv', 'U'], ['hls', 'Lightness'], ['yiq', 'I'], ['cmy', 'Magenta']]) {
    await spaceField.selectOption(space);
    await expect(button(curves, label)).toBeVisible();
    await expect(points).toHaveCount(2);
  }
  await spaceField.click({ modifiers: ['Control'] });
  await expect(spaceField).toHaveValue('rgb');
  await expect(points).toHaveCount(3);
  await expect.poll(async () => (await output()).name).toBe('Curves.png');
  await button(curves, 'Alpha').click();
  const area = await graph.boundingBox();
  assert(area);
  await page.mouse.move(area.x + area.width * .5, area.y + area.height * .5);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * .55, area.y + area.height * .65, { steps: 6 });
  await page.mouse.up();
  await expect(points).toHaveCount(3);
  await set(input, .502);
  await set(out, .25);
  await button(page, 'Back').click();
  await expect.poll(() => preview.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual([64, 32]);
  const rgba = await preview.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  });
  assert.deepEqual(rgba, [128, 0, 0, 64]);
  await openSpaceNode(page, editor);
  await button(curves, 'Alpha').click();
  await points.nth(1).click();
  await graph.press('Delete');
  await expect(points).toHaveCount(2);
  await button(curves, 'Red').click();
  await button(curves, 'Reset curve').click();
  await expect.poll(async () => (await output()).versionId).toBe(asset.content.asset.versionId);
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
console.log('Editor Curves PASS:', run);
