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
const run = await mkdtemp(path.join(parent, 'editor-contrast-'));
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
    ctx.fillStyle = 'rgba(16, 80, 224, 0.5)';
    ctx.fillRect(0, 0, 64, 32);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const file = path.join(run, 'Contrast input.png');
  await writeFile(file, Buffer.from(png, 'base64'));
  const title = 'Editor Contrast qualification';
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
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await links.getByLabel('Source port').selectOption(asset.id + ':file');
  await links.getByLabel('Target port').selectOption(editorId + ':images');
  await button(links, 'Connect').click();
  await button(links, 'Close links').click();
  await openSpaceNode(page, editor);
  const canvas = page.getByLabel('Pipeline canvas', { exact: true });
  await chromeCommand(page, 'New node', 'Contrast');
  await expect(button(canvas, 'Resize Contrast')).toBeEnabled();
  const view = await api('view');
  const document = JSON.parse(view.space.nodes.find(node => node.id === editorId).content.payload).canvas;
  const id = kind => document.elements.find(node => node.kind === kind).id;
  const contrastId = id('contrast');
  const second = { ...document.elements.find(node => node.id === contrastId), id: randomUUID(), position: { x: 708, y: 0 } };
  const viewer = { id: randomUUID(), kind: 'view', position: { x: 1130, y: 10 }, width: 294, height: 200, text: '' };
  const positions = { import: { x: 0, y: 130 }, contrast: { x: 290, y: 0 }, export: { x: 1130, y: 320 } };
  const line = (from, to) => ({ id: randomUUID(), from, to, route: 'orthogonal', text: '', sourcePort: 'image' });
  await button(page, 'Back').click();
  await api('apply', { projectId, operationId: randomUUID(), baseRevision: (await api('view')).revision,
    change: { kind: 'editEditorCanvas', id: editorId, document: {
      ...document, elements: [...document.elements.map(item => ({ ...item, position: positions[item.kind] })), second, viewer],
      lines: [line(id('import'), contrastId), line(contrastId, second.id), line(second.id, viewer.id), line(viewer.id, id('export'))],
    } } });
  await choose([path.join(run, title)]);
  await chromeCommand(page, 'File', 'Open Project…');
  await expect(button(page, 'Fit all')).toBeEnabled();
  await button(page, 'Fit all').click();
  const output = async () => (await api('view')).editorOutputs[editorId];
  assert.equal((await output()).versionId, asset.content.asset.versionId);
  async function readOutput() {
    const versionId = (await output()).versionId;
    const { src } = await api('previewAsset', { projectId, nodeId: editorId, versionId });
    return page.evaluate(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    }, src);
  }
  const original = await readOutput();
  await openSpaceNode(page, editor);
  await button(canvas, 'Fit all').click();
  const card = id => canvas.locator(`.react-flow__node[data-id="${id}"]`);
  const forward = card(contrastId);
  const reverse = card(second.id);
  const rendered = card(viewer.id).locator(':is(.editor-view-body,.comparison-stage) img');
  await expect(rendered).toHaveClass('alpha-checker');
  await expect(forward.getByText('Image in', { exact: true })).toBeVisible();
  await expect(forward.getByText('Image out', { exact: true })).toBeVisible();
  await expect(button(forward, 'Alpha')).toHaveAttribute('aria-pressed', 'false');
  const number = (node, name) => node.getByRole('spinbutton', { name, exact: true });
  async function set(node, name, value) {
    const field = number(node, name);
    await field.fill(String(value));
    await field.press('Enter');
    await expect(button(node, 'Resize Contrast')).toBeEnabled();
  }
  await set(forward, 'Low', .2);
  const low = forward.getByRole('slider', { name: 'Low slider', exact: true });
  await low.press('ArrowRight');
  await expect(number(forward, 'Low')).toHaveValue('0.201');
  await number(forward, 'Low').click({ modifiers: ['Control'] });
  await expect(number(forward, 'Low')).toHaveValue('0');
  await button(forward, 'Alpha').click();
  await button(forward, 'Alpha').click({ modifiers: ['Control'] });
  await expect(button(forward, 'Alpha')).toHaveAttribute('aria-pressed', 'false');
  const initialImage = await rendered.getAttribute('src');
  await set(forward, 'Contrast', 1);
  await expect(rendered).not.toHaveAttribute('src', initialImage);
  await set(reverse, 'Contrast', 1);
  await button(reverse, 'Reverse').click();
  await expect.poll(readOutput).toEqual(original);
  const black = forward.getByRole('checkbox', { name: 'Clip black', exact: true });
  const white = forward.getByRole('checkbox', { name: 'Clip white', exact: true });
  await black.check();
  await expect.poll(readOutput).toEqual([64, ...original.slice(1)]);
  await white.check();
  await expect.poll(async () => (await readOutput()).map((v, i) => i === 2 && Math.abs(v - 191) <= 1 ? 191 : v))
    .toEqual([64, original[1], 191, original[3]]);
  await black.click({ modifiers: ['Control'] });
  await expect(black).not.toBeChecked();
  await white.click({ modifiers: ['Control'] });
  await expect.poll(readOutput).toEqual(original);
  await button(page, 'Back').click();
  const preview = editor.locator('.asset-card-preview');
  await expect.poll(() => preview.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual([64, 32]);
  assert.equal((await output()).name, 'Contrast.png');
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
console.log('Editor Contrast PASS:', run);
