import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'editor-text-'));
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
const page = await app.firstWindow();
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dimensions = image => image.evaluate(img => [img.naturalWidth, img.naturalHeight]);
const pixels = image => image.evaluate(img => {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const bytes = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let maxAlpha = 0;
  let clear = 0;
  let brightest = [0, 0, 0];
  for (let index = 0; index < bytes.length; index += 4) {
    const alpha = bytes[index + 3];
    if (alpha === 0) clear++;
    if (alpha <= maxAlpha) continue;
    brightest = Array.from(bytes.slice(index, index + 3));
    maxAlpha = alpha;
  }
  return { maxAlpha, clear, brightest };
});

try {
  page.setDefaultTimeout(15_000);
  async function choose(files) {
    await app.evaluate(({ BrowserWindow, dialog }, files) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 850 });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
    }, files);
  }
  const state = () => page.evaluate(async () => {
    const reply = await window.forge.project.view();
    if (!reply.ok) throw new Error(JSON.stringify(reply.error));
    return reply.value.space;
  });
  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Editor Text qualification');
  await button(page, 'Create project').click();
  await chromeCommand(page, 'Add object', 'Add Pipeline');
  const editorId = (await state()).nodes.find(item => item.content.typeId === 'forge.pipeline').id;
  const editor = page.getByLabel('Space canvas', { exact: true }).locator(`.react-flow__node[data-id="${editorId}"]`);
  const preview = editor.locator('.asset-card-preview');
  await openSpaceNode(page, editor);
  const canvas = page.getByLabel('Pipeline canvas', { exact: true });
  const node = name => canvas.getByRole('group', { name, exact: true });
  const surface = await canvas.boundingBox();
  assert(surface);
  async function add(name, x, y) {
    await page.mouse.click(surface.x + surface.width * x, surface.y + surface.height * y);
    await page.keyboard.press('Tab');
    await canvas.getByRole('menuitem', { name, exact: true }).click();
    await expect(button(node(name), 'Resize ' + name)).toBeEnabled();
  }
  async function connect(from, to) {
    const source = await node(from).locator('.react-flow__handle.source[data-handleid="image"]').boundingBox();
    const target = await node(to).locator('.react-flow__handle.target[data-handleid="image"]').boundingBox();
    assert(source && target);
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(node(to).locator('.react-flow__handle.target[data-handleid="image"]')).toHaveAttribute('data-connected', 'true');
    await expect(button(node(to), 'Resize ' + to)).toBeEnabled();
  }

  await add('Text', .04, .05);
  await add('Viewer', .60, .08);
  await button(canvas, 'Fit all').click();
  const text = node('Text');
  const field = text.getByRole('textbox', { name: 'Text', exact: true });
  const rendered = node('Viewer').locator(':is(.editor-view-body,.comparison-stage) img');
  await expect(text.locator('.react-flow__handle.target')).toHaveCount(0);
  await expect(text.getByText('Image out', { exact: true })).toBeVisible();
  const font = text.getByLabel('Font', { exact: true });
  await expect(font.locator('option[value=Arial]')).toHaveCount(1);
  await font.selectOption('Arial');
  await font.click({ modifiers: ['Control'] });
  await expect(font).toHaveValue('sans-serif');
  await field.fill('Forge\nТекст');
  await field.press('Control+Enter');
  await expect(field).toHaveValue('Forge\nТекст');
  const size = text.getByRole('spinbutton', { name: 'Size', exact: true });
  await size.fill('0.18');
  await size.press('Enter');
  await size.click({ modifiers: ['Control'] });
  await expect(size).toHaveValue('0.08');
  await connect('Text', 'Viewer');
  await connect('Viewer', 'Export');
  await expect(rendered).toHaveCount(0);
  await button(page, 'Back').click();
  await expect(preview).toHaveCount(0);
  await openSpaceNode(page, editor);
  await add('Frame', .75, .75);
  await button(canvas, 'Fit all').click();
  const width = node('Frame').getByRole('spinbutton', { name: 'Width', exact: true });
  await width.fill('320');
  await width.press('Enter');
  await expect(rendered).toHaveClass('alpha-checker');
  await expect.poll(() => dimensions(rendered)).toEqual([320, 180]);
  const previousImage = await rendered.getAttribute('src');
  await button(text, 'Text color').click();
  const color = page.getByRole('dialog', { name: 'Color' });
  await color.getByLabel('HEX').fill('#FF0000');
  await color.getByLabel('Alpha').fill('128');
  await button(color, 'OK').click();
  await expect(rendered).not.toHaveAttribute('src', previousImage);
  await expect.poll(() => dimensions(rendered)).toEqual([320, 180]);
  await button(page, 'Back').click();
  await expect.poll(() => dimensions(preview)).toEqual([320, 180]);
  const layer = await pixels(preview);
  assert.equal(layer.maxAlpha, 128);
  assert.deepEqual(layer.brightest, [255, 0, 0]);
  assert(layer.clear > 0);
  assert.equal(await preview.evaluate(img => getComputedStyle(img).backgroundImage), 'none');

  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 200;
    return canvas.toDataURL().split(',')[1];
  });
  const file = path.join(run, 'Frame basis.png');
  await writeFile(file, Buffer.from(png, 'base64'));
  await choose([file]);
  await button(page, 'Import files').click();
  const asset = async () => (await state()).nodes.find(item => item.content.asset?.name === 'Frame basis.png');
  await expect.poll(async () => (await asset())?.id).toBeTruthy();
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await links.getByLabel('Source port').selectOption((await asset()).id + ':file');
  await links.getByLabel('Target port').selectOption(editorId + ':images');
  await button(links, 'Connect').click();
  await button(links, 'Close links').click();
  await expect.poll(() => dimensions(preview)).toEqual([400, 200]);
  assert.equal((await pixels(preview)).maxAlpha, 128);
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
console.log('Editor Text PASS:', run);
