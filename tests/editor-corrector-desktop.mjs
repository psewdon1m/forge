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
const run = await mkdtemp(path.join(parent, 'editor-corrector-'));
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
    ctx.fillRect(0, 0, 32, 32);
    ctx.fillStyle = 'rgb(192, 192, 192)';
    ctx.fillRect(32, 0, 32, 32);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const file = path.join(run, 'Colors.png');
  await writeFile(file, Buffer.from(png, 'base64'));
  const title = 'Editor Corrector qualification';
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
  const corrector = canvas.getByRole('group', { name: 'Corrector', exact: true });
  await chromeCommand(page, 'New node', 'Corrector');
  await expect(button(corrector, 'Resize Corrector')).toBeEnabled();
  const view = await api('view');
  const document = JSON.parse(view.space.nodes.find(node => node.id === editorId).content.payload).canvas;
  const id = kind => document.elements.find(node => node.kind === kind).id;
  const correctorId = id('corrector');
  const background = { id: randomUUID(), kind: 'background', position: { x: 0, y: 230 },
    width: 320, height: 260, text: '', background: { mode: 'solid', color: [128, 128, 128, 255] } };
  const viewer = { id: randomUUID(), kind: 'view', position: { x: 870, y: 170 }, width: 340, height: 210, text: '' };
  const place = { import: { x: 20, y: 90 }, corrector: { x: 410, y: 0 }, export: { x: 900, y: 430 } };
  const line = (from, to, targetPort) => ({ id: randomUUID(), from, to, route: 'orthogonal', text: '', sourcePort: 'image', targetPort });
  await button(page, 'Back').click();
  await api('apply', { projectId, operationId: randomUUID(), baseRevision: (await api('view')).revision,
    change: { kind: 'editEditorCanvas', id: editorId, document: {
      ...document, elements: [...document.elements.map(item => ({ ...item, position: place[item.kind] })), background, viewer],
      lines: [line(id('import'), correctorId), line(correctorId, viewer.id), line(viewer.id, id('export'))],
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
  const reference = corrector.locator('.react-flow__handle.target[data-handleid="reference"]');
  await expect(reference).toHaveAttribute('aria-label', 'Reference input, unconnected');
  const set = async (name, value) => {
    const field = corrector.getByRole('spinbutton', { name, exact: true });
    await field.fill(String(value));
    await field.press('Enter');
    await expect(button(corrector, 'Resize Corrector')).toBeEnabled();
  };
  const scopes = () => api('editorCorrectorScopes', { projectId, targetId: editorId, correctorId });
  await button(corrector, 'Red').click();
  await set('Gain', 2);
  await expect.poll(async () => (await scopes()).output[1][128]).toBe(128 * 32 * 32);
  const range = corrector.getByLabel('Range', { exact: true });
  const gain = corrector.getByRole('spinbutton', { name: 'Gain', exact: true });
  await range.selectOption('1');
  await expect(gain).toHaveValue('1');
  await range.click({ modifiers: ['Control'] });
  await expect(gain).toHaveValue('2');
  await gain.click({ modifiers: ['Control'] });
  await expect.poll(async () => (await output()).versionId).toBe(asset.content.asset.versionId);

  await button(corrector, 'Levels').click();
  await expect(corrector.locator('.corrector-scope polyline[data-trace=input]')).toBeVisible();
  await set('Output white', .5);
  await expect.poll(async () => (await scopes()).output[1][32]).toBe(128 * 32 * 32);
  await button(corrector, 'Reset all levels').click();
  await button(corrector, 'Histogram').click();
  await button(corrector, 'RGB').click();
  await button(corrector, 'Equalize').click();
  await expect.poll(async () => (await scopes()).output[0][0]).toBe(128 * 32 * 32);
  await button(corrector, 'Match').click();
  await expect(corrector.getByText('Connect Reference to match its histogram.', { exact: true })).toBeVisible();
  const source = await canvas.locator(`.react-flow__node[data-id="${background.id}"] .react-flow__handle.source`).boundingBox();
  const target = await reference.boundingBox();
  assert(source && target);
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(reference).toHaveAttribute('data-connected', 'true');
  await expect(corrector.locator('.corrector-scope polyline[data-trace=reference]')).toBeVisible();
  await expect.poll(async () => (await scopes()).output[0][128]).toBe((128 + 255) * 32 * 32);
  await button(corrector, 'Reset histogram').click();
  await button(corrector, 'Suppress').click();
  await set('Red suppression', 0);
  await expect.poll(async () => (await scopes()).output[1][14]).toBe(128 * 32 * 32);
  assert.equal((await output()).name, 'Corrector.png');
  await button(page, 'Back').click();
  await expect.poll(() => preview.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual([64, 32]);
  const rgba = await preview.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  });
  assert.deepEqual(rgba, [14, 14, 14, 128]);
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
console.log('Editor Corrector PASS:', run);
