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
const run = await mkdtemp(path.join(parent, 'editor-generators-'));
const profile = path.join(run, 'Profile');
const title = 'Editor generators qualification';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
} });
const page = await app.firstWindow();

try {
  page.setDefaultTimeout(15_000);
  await app.evaluate(({ BrowserWindow, dialog }, run) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setBounds({ width: 1280, height: 850 });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [run] });
  }, run);
  const api = (method, input) => page.evaluate(async ([method, input]) => {
    const reply = await window.forge.project[method](input);
    if (!reply.ok) throw new Error(JSON.stringify(reply.error));
    return reply.value;
  }, [method, input]);
  const state = () => api('view');
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill(title);
  await button(page, 'Create project').click();
  await chromeCommand(page, 'New node', 'Pipeline');
  await chromeCommand(page, 'New node', 'Palette');
  await button(page, 'Fit all').click();
  const { space } = await state();
  const editorId = space.nodes.find(item => item.content.typeId === 'forge.pipeline').id;
  const paletteId = space.nodes.find(item => item.content.typeId === 'forge.palette').id;
  const projectId = space.projectId;
  const editor = page.getByLabel('Space canvas', { exact: true }).locator(`.react-flow__node[data-id="${editorId}"]`);
  const preview = editor.locator('.asset-card-preview');
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await links.getByLabel('Source port').selectOption(editorId + ':image');
  await links.getByLabel('Target port').selectOption(paletteId + ':images');
  await button(links, 'Connect').click();
  await button(links, 'Close links').click();
  const linkId = (await state()).space.links.find(item => item.source.nodeId === editorId).id;
  const output = async () => (await api('linkedAssets', { projectId, targetId: paletteId, linkId, offset: 0, limit: 1 })).items[0];
  assert.equal(await output(), undefined);

  await openSpaceNode(page, editor);
  const canvas = page.getByLabel('Pipeline canvas', { exact: true });
  const node = name => canvas.getByRole('group', { name, exact: true });
  const surface = await canvas.boundingBox();
  assert(surface);
  async function add(name, x, y) {
    await page.mouse.click(surface.x + surface.width * x, surface.y + surface.height * y);
    await page.keyboard.press('Tab');
    await canvas.getByRole('menuitem', { name, exact: true }).click();
    await expect(node(name)).toHaveCount(1);
    await expect(button(node(name), 'Resize ' + name)).toBeEnabled();
  }
  await add('Background', .04, .06);
  await add('Frame', .65, .06);
  await add('Viewer', .43, .64);
  await button(canvas, 'Fit all').click();
  const body = node('Viewer').locator(':is(.editor-view-body,.comparison-stage) img');
  const background = node('Background');
  const frame = node('Frame');
  for (const source of [background, frame]) {
    await expect(source.locator('.react-flow__handle.target')).toHaveCount(0);
    await expect(source.locator('.react-flow__handle.source[data-handleid="image"]')).toHaveCount(1);
  }
  await button(page, 'New node').click();
  await expect(page.getByRole('menu', { name: 'New node' }).getByRole('menuitem', { name: 'Frame', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');

  const frameField = name => frame.getByRole('spinbutton', { name, exact: true });
  await frame.getByLabel('Preset', { exact: true }).selectOption('Square');
  await expect(frameField('Width')).toHaveValue('1080');
  await expect(frame.getByLabel('Aspect ratio')).toHaveValue('1:1');
  await frameField('Width').click({ modifiers: ['Control'] });
  await expect(frameField('Width')).toHaveValue('1920');
  await expect(frameField('Height')).toHaveValue('1920');
  await frame.getByLabel('Preset', { exact: true }).click({ modifiers: ['Control'] });
  await expect(frameField('Height')).toHaveValue('1080');
  await frame.getByLabel('Preset', { exact: true }).selectOption('Square');
  await frame.getByLabel('Aspect ratio').fill('4:3');
  await frame.getByLabel('Aspect ratio').press('Enter');
  await expect(frameField('Width')).toHaveValue('1440');
  await frameField('Width').fill('128');
  await frameField('Width').press('Enter');
  await expect(frameField('Height')).toHaveValue('96');

  const type = background.getByLabel('Type', { exact: true });
  await type.selectOption('fourCorner');
  await expect(button(background, 'Bottom right')).toBeVisible();
  await type.selectOption('gradient');
  await button(background, 'Add stop').click();
  await expect(background.getByRole('spinbutton', { name: 'Stop 2 position (%)' })).toHaveValue('50');
  await type.selectOption('vertical');
  await expect(button(background, 'Bottom')).toBeVisible();
  await type.selectOption('horizontal');
  await expect(button(background, 'Right')).toBeVisible();
  await type.selectOption('solid');
  await button(background, 'Color').click();
  const color = page.getByRole('dialog', { name: 'Color' });
  await color.getByLabel('HEX').fill('#4080C0');
  await color.getByLabel('Alpha').fill('128');
  await color.getByLabel('Alpha').click({ modifiers: ['Control'] });
  await expect(color.getByLabel('Alpha')).toHaveValue('255');
  await expect(color.getByLabel('HEX')).toHaveValue('#4080C0');
  await color.getByLabel('HEX').click({ modifiers: ['Control'] });
  await expect(color.getByLabel('HEX')).toHaveValue('#000000');
  await color.getByLabel('HEX').fill('#4080C0');
  await color.getByLabel('Alpha').fill('128');
  await button(color, 'OK').click();
  await expect(background.getByRole('spinbutton', { name: 'Alpha', exact: true })).toHaveValue('128');
  await background.getByRole('slider', { name: 'Red slider', exact: true }).click({ modifiers: ['Control'] });
  const red = background.getByRole('spinbutton', { name: 'Red', exact: true });
  await expect(red).toHaveValue('0');
  await expect(background.getByRole('spinbutton', { name: 'Green', exact: true })).toHaveValue('128');
  await button(background, 'Color').click({ modifiers: ['Control'] });
  await expect(color).toHaveCount(0);
  await expect(background.getByRole('spinbutton', { name: 'Alpha', exact: true })).toHaveValue('255');
  await button(background, 'Color').click();
  await color.getByLabel('HEX').fill('#4080C0');
  await color.getByLabel('Alpha').fill('128');
  await button(color, 'OK').click();

  async function connect(from, to, port = 'image') {
    const source = await node(from).locator(`.react-flow__handle.source[data-handleid="${port}"]`).boundingBox();
    const target = await node(to).locator('.react-flow__handle.target[data-handleid="image"]').boundingBox();
    assert(source && target);
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(node(to).locator('.react-flow__handle.target[data-handleid="image"]')).toHaveAttribute('data-connected', 'true');
  }
  const dimensions = image => image.evaluate(img => [img.naturalWidth, img.naturalHeight]);
  const pixels = image => image.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  });
  await connect('Background', 'Viewer');
  await expect(body).toHaveClass('alpha-checker');
  await expect.poll(() => dimensions(body)).toEqual([128, 96]);
  await connect('Viewer', 'Export');
  await expect.poll(async () => (await output())?.name).toBe('Background.png');
  const generated = await output();
  await button(page, 'Back').click();
  await expect(preview).toBeVisible();
  await expect.poll(() => dimensions(preview)).toEqual([128, 96]);
  const solid = await pixels(preview);
  assert.equal(solid[3], 128);
  assert(solid.slice(0, 3).every((channel, index) => Math.abs(channel - [64, 128, 192][index]) <= 1));
  assert.equal(await preview.evaluate(img => getComputedStyle(img).backgroundImage), 'none');

  await openSpaceNode(page, editor);
  await add('Channel Separation', .18, .72);
  await button(canvas, 'Fit all').click();
  await connect('Background', 'Channel Separation');
  const splitter = node('Channel Separation');
  const chroma = splitter.getByRole('combobox', { name: 'Chroma', exact: true });
  const inputAlpha = splitter.getByRole('combobox', { name: 'Input alpha', exact: true });
  await expect(chroma).toHaveValue('constantLuma');
  await expect(inputAlpha).toHaveValue('straight');
  for (const [group, count] of [['Color components', 3], ['Color difference', 4], ['Achromatic', 2]]) {
    await expect(splitter.getByRole('group', { name: group, exact: true }).locator('.react-flow__handle.source')).toHaveCount(count);
  }
  // The legacy Image out mask must not affect the separate component outputs.
  await button(splitter.getByRole('group', { name: 'Image out channels' }), 'Red').click();
  const separatedRgb = {
    r: [64, 0, 0], g: [0, 128, 0], b: [0, 0, 192], y: [119, 119, 119], a: [128, 128, 128],
    cr: [93, 138, 128], cb: [128, 124, 167], v: [90, 146, 128], u: [128, 119, 170],
  };
  async function outputPixels() {
    const asset = await output();
    if (asset?.name !== 'Channels.png') return undefined;
    const { src } = await api('previewAsset', { projectId, nodeId: editorId, versionId: asset.versionId });
    return page.evaluate(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    }, src);
  }
  for (const [channel, rgb] of Object.entries(separatedRgb)) {
    const previousSource = await body.getAttribute('src');
    await connect('Channel Separation', 'Viewer', 'channel:' + channel);
    await expect(body).not.toHaveAttribute('src', previousSource);
    await expect.poll(() => dimensions(body)).toEqual([128, 96]);
    await expect.poll(outputPixels).toEqual([...rgb, 255]);
  }
  const constantLumaVersion = (await output()).versionId;
  await chroma.selectOption('complementary');
  await expect.poll(outputPixels).toEqual([85, 85, 170, 255]);
  await expect.poll(async () => (await output())?.versionId).not.toBe(constantLumaVersion);
  await button(page, 'Back').click();
  await expect.poll(() => dimensions(preview)).toEqual([128, 96]);
  await expect.poll(() => pixels(preview)).toEqual([85, 85, 170, 255]);
  await openSpaceNode(page, editor);
  await expect(chroma).toHaveValue('complementary');
  await chroma.selectOption('constantLuma');
  await expect.poll(async () => (await output())?.versionId).toBe(constantLumaVersion);
  await connect('Channel Separation', 'Viewer', 'channel:r');
  await inputAlpha.selectOption('premultiplied');
  await expect.poll(outputPixels).toEqual([128, 0, 0, 255]);
  await inputAlpha.selectOption('straight');
  await expect.poll(outputPixels).toEqual([64, 0, 0, 255]);
  await connect('Frame', 'Export');
  await expect.poll(async () => (await output())?.name).toBe('Frame.png');
  await button(page, 'Back').click();
  await expect(preview).toBeVisible();
  await expect.poll(() => pixels(preview)).toEqual([0, 0, 0, 0]);
  await openSpaceNode(page, editor);
  await connect('Background', 'Viewer');
  await connect('Viewer', 'Export');
  await expect.poll(async () => (await output())?.versionId).toBe(generated.versionId);
  await frameField('Height').fill('120');
  await frameField('Height').press('Enter');
  await expect.poll(() => dimensions(body)).toEqual([160, 120]);
  await button(page, 'Back').click();
  await expect.poll(() => dimensions(preview)).toEqual([160, 120]);
  assert.notEqual((await output()).versionId, generated.versionId);
  assert.equal((await pixels(preview))[3], 128);

  await openSpaceNode(page, editor);
  await frame.getByText('Frame', { exact: true }).click();
  await page.keyboard.press('Delete');
  await expect(frame).toHaveCount(0);
  await expect(body).toHaveCount(0);
  await expect.poll(output).toBeUndefined();
  await button(page, 'Back').click();
  await expect(preview).toHaveCount(0);

  const inputs = [['Input 1.png', 41, 25], ['Input 2.png', 67, 31]];
  const files = await Promise.all(inputs.map(async ([name, width, height]) => {
    const base64 = await page.evaluate(([width, height]) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      return canvas.toDataURL().split(',')[1];
    }, [width, height]);
    const file = path.join(run, name);
    await writeFile(file, Buffer.from(base64, 'base64'));
    return file;
  }));
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
  }, files);
  await button(page, 'Import files').click();
  await expect.poll(async () => (await state()).space.nodes.filter(node => node.content.kind === 'asset').length).toBe(2);
  for (const [name, width, height] of inputs) {
    const asset = (await state()).space.nodes.find(node => node.content.asset?.name === name);
    await chromeCommand(page, 'View', 'Data Links…');
    await links.getByLabel('Source port').selectOption(asset.id + ':file');
    await links.getByLabel('Target port').selectOption(editorId + ':images');
    await button(links, 'Connect').click();
    await button(links, 'Close links').click();
    await button(page, 'Fit all').click();
    await expect.poll(() => dimensions(preview)).toEqual([width, height]);
    assert.equal((await output()).name, 'Background.png');
    assert.equal((await pixels(preview))[3], 128);
    await editor.press('Enter');
    await expect.poll(() => dimensions(body)).toEqual([width, height]);
    await button(page, 'Back').click();
  }
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
console.log('Editor generators PASS:', run);
