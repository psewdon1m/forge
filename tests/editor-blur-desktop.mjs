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
const run = await mkdtemp(path.join(parent, 'editor-blur-'));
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
    canvas.width = 19;
    canvas.height = 9;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'blue';
    ctx.fillRect(9, 4, 1, 1);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const file = path.join(run, 'Blur input.png');
  await writeFile(file, Buffer.from(png, 'base64'));
  const title = 'Editor Blur qualification';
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
  const blur = canvas.getByRole('group', { name: 'Blur', exact: true });
  await chromeCommand(page, 'New node', 'Blur');
  await expect(button(blur, 'Resize Blur')).toBeEnabled();
  const view = await api('view');
  const document = JSON.parse(view.space.nodes.find(node => node.id === editorId).content.payload).canvas;
  const id = kind => document.elements.find(node => node.kind === kind).id;
  const viewer = { id: randomUUID(), kind: 'view', position: { x: 800, y: 10 }, width: 294, height: 200, text: '' };
  const positions = { import: { x: 0, y: 130 }, blur: { x: 350, y: 0 }, export: { x: 800, y: 320 } };
  const line = (from, to) => ({ id: randomUUID(), from, to, route: 'orthogonal', text: '', sourcePort: 'image' });
  await button(page, 'Back').click();
  await api('apply', { projectId, operationId: randomUUID(), baseRevision: (await api('view')).revision,
    change: { kind: 'editEditorCanvas', id: editorId, document: {
      ...document, elements: [...document.elements.map(item => ({ ...item, position: positions[item.kind] })), viewer],
      lines: [line(id('import'), id('blur')), line(id('blur'), viewer.id), line(viewer.id, id('export'))],
    } } });
  await choose([path.join(run, title)]);
  await chromeCommand(page, 'File', 'Open Project…');
  await expect(button(page, 'Fit all')).toBeEnabled();
  await button(page, 'Fit all').click();
  const output = async () => (await api('view')).editorOutputs[editorId];
  async function pixels() {
    const versionId = (await output()).versionId;
    const { src } = await api('previewAsset', { projectId, nodeId: editorId, versionId });
    return page.evaluate(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return {
        row: Array.from(ctx.getImageData(0, 4, 19, 1).data).filter((_, index) => index % 4 === 3),
        left: Array.from(ctx.getImageData(8, 4, 1, 1).data),
        above: ctx.getImageData(9, 3, 1, 1).data[3],
      };
    }, src);
  }
  await openSpaceNode(page, editor);
  await button(canvas, 'Fit all').click();
  const rendered = canvas.locator(`.react-flow__node[data-id="${viewer.id}"] :is(.editor-view-body,.comparison-stage) img`);
  await expect(rendered).toHaveClass('alpha-checker');
  await expect(blur.getByText('Image in', { exact: true })).toBeVisible();
  await expect(blur.getByText('Image out', { exact: true })).toBeVisible();
  const filter = blur.getByRole('combobox', { name: 'Filter', exact: true });
  const number = name => blur.getByRole('spinbutton', { name, exact: true });
  const lock = blur.getByRole('checkbox', { name: 'Lock X/Y', exact: true });
  const set = async (name, value) => {
    await number(name).fill(String(value));
    await number(name).press('Enter');
    await expect(button(blur, 'Resize Blur')).toBeEnabled();
  };
  await expect(filter).toHaveValue('fastGaussian');
  await expect(number('Size (px)')).toHaveValue('1');
  await set('Blend', 0);
  await expect.poll(async () => (await output()).versionId).toBe(asset.content.asset.versionId);
  await number('Blend').click({ modifiers: ['Control'] });
  await expect(number('Blend')).toHaveValue('1');
  await lock.uncheck();
  await set('Size X (px)', 3);
  await set('Size Y (px)', 0);
  const profiles = new Set();
  for (const name of ['box', 'bartlett', 'multiBox', 'gaussian', 'fastGaussian']) {
    await filter.selectOption(name);
    await expect(button(blur, 'Resize Blur')).toBeEnabled();
    if (name === 'multiBox') await expect(number('Passes')).toHaveValue('4');
    else await expect(number('Passes')).toHaveCount(0);
    const { row, left, above } = await pixels();
    assert.deepEqual(left.slice(0, 3), [0, 0, 255]);
    assert(left[3] > 0);
    assert.equal(above, 0);
    profiles.add(row.join(','));
  }
  assert.equal(profiles.size, 5);
  await button(blur, 'Alpha').click();
  await expect.poll(async () => (await pixels()).left[3]).toBe(0);
  await button(blur, 'Alpha').click({ modifiers: ['Control'] });
  await expect(button(blur, 'Alpha')).toHaveAttribute('aria-pressed', 'true');
  await filter.selectOption('box');
  await filter.click({ modifiers: ['Control'] });
  await expect(filter).toHaveValue('fastGaussian');
  await lock.click({ modifiers: ['Control'] });
  await expect(lock).toBeChecked();
  await expect(number('Size (px)')).toHaveValue('3');
  await expect.poll(async () => (await pixels()).above).toBeGreaterThan(0);
  await button(page, 'Back').click();
  const preview = editor.locator('.asset-card-preview');
  await expect.poll(() => preview.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual([19, 9]);
  assert.equal((await output()).name, 'Blur.png');
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
console.log('Editor Blur PASS:', run);
