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
const run = await mkdtemp(path.join(parent, 'editor-transform-'));
const profile = path.join(run, 'Profile');
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
} });
const page = await app.firstWindow();
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

try {
  page.setDefaultTimeout(15_000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 850 }));
  const choose = files => app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
  }, files);
  const names = ['80x40.png', '160x80.png'];
  const data = await page.evaluate(() => [80, 160].map(width => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = width / 2;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(200 30 10 / .75)';
    ctx.fillRect(8, 6, 16, 10);
    return canvas.toDataURL('image/png').split(',')[1];
  }));
  const files = names.map(name => path.join(run, name));
  await Promise.all(files.map((file, i) => writeFile(file, Buffer.from(data[i], 'base64'))));

  async function api(method, input) {
    return page.evaluate(async ([method, input]) => {
      const reply = await window.forge.project[method](input);
      if (!reply.ok) throw new Error(JSON.stringify(reply.error));
      return reply.value;
    }, [method, input]);
  }
  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Editor Transform qualification');
  await button(page, 'Create project').click();
  await choose(files);
  await button(page, 'Import files').click();
  await expect.poll(async () => (await api('view')).space.nodes.length).toBe(2);
  await chromeCommand(page, 'New node', 'Pipeline');
  await chromeCommand(page, 'New node', 'Palette');
  await button(page, 'Fit all').click();
  const { space } = await api('view');
  const projectId = space.projectId;
  const editorId = space.nodes.find(item => item.content.typeId === 'forge.pipeline').id;
  const paletteId = space.nodes.find(item => item.content.typeId === 'forge.palette').id;
  const assetIds = names.map(name => space.nodes.find(item => item.content.asset?.name === name).id);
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
  await dataLink(assetIds[0] + ':file', editorId + ':images');
  await dataLink(editorId + ':image', paletteId + ':images');
  const linkId = (await api('view')).space.links.find(link => link.source.nodeId === editorId).id;
  const output = async () => (await api('linkedAssets', { projectId, targetId: paletteId, linkId, offset: 0, limit: 1 })).items[0];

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
  await add('Transform', .05, .62);
  await add('Viewer', .53, .08);
  await button(canvas, 'Fit all').click();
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
  await connect('Import', 'Transform');
  await connect('Transform', 'Viewer');
  const rendered = node('Viewer').locator(':is(.editor-view-body,.comparison-stage) img');
  await expect(rendered).toHaveClass('alpha-checker');
  await expect.poll(() => rendered.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual([80, 40]);
  await connect('Viewer', 'Export');
  await expect.poll(async () => (await output())?.name).toBe('Transform.png');
  const transform = node('Transform');
  const units = transform.getByLabel('Coordinates', { exact: true });
  const coordinate = label => transform.getByRole('spinbutton', { name: label, exact: true });
  await expect(coordinate('Center X')).toHaveValue('0.5');
  await units.selectOption('pixels');
  await expect(coordinate('Center X')).toHaveValue('40');
  await expect(coordinate('Pivot Y')).toHaveValue('20');
  await coordinate('Center X').fill('49');
  await coordinate('Center X').press('Enter');
  await transform.getByText('Transform', { exact: true }).click();
  const handle = button(node('Viewer'), 'Move Transform center');
  await expect(handle).toBeVisible();
  await handle.press('ArrowRight');
  await expect(coordinate('Center X')).toHaveValue('50');
  await units.selectOption('relative');
  await expect(coordinate('Center X')).toHaveValue('0.625');
  await expect(coordinate('Pivot X')).toHaveValue('0.5');
  await button(page, 'Back').click();
  await expect(preview).toBeVisible();
  const alphas = (image, locations) => image.evaluate((img, locations) => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return locations.map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3]);
  }, locations);
  await expect.poll(() => alphas(preview, [[9, 8], [23, 8], [35, 8]])).toEqual([0, 191, 0]);
  const first = await output();
  await dataLink(assetIds[1] + ':file', editorId + ':images');
  await expect.poll(async () => (await output())?.versionId).not.toBe(first.versionId);
  await expect.poll(() => preview.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual([160, 80]);
  await expect.poll(() => alphas(preview, [[20, 8], [40, 8], [50, 8]])).toEqual([0, 191, 0]);
  await openSpaceNode(page, editor);
  await expect(units).toHaveValue('relative');
  await expect(coordinate('Center X')).toHaveValue('0.625');
  await units.selectOption('pixels');
  await expect(coordinate('Center X')).toHaveValue('100');
  await expect(coordinate('Pivot Y')).toHaveValue('40');
  await coordinate('Center X').click({ modifiers: ['Control'] });
  await expect(coordinate('Center X')).toHaveValue('80');
  await expect(units).toHaveValue('pixels');
  await coordinate('Center X').fill('101');
  await coordinate('Center X').click({ modifiers: ['Control'] });
  await expect(coordinate('Center X')).toHaveValue('80');
  await expect(coordinate('Pivot Y')).toHaveValue('40');
  const flip = button(transform, 'Flip horizontally');
  await flip.click();
  await expect(flip).toHaveAttribute('aria-pressed', 'true');
  await flip.click({ modifiers: ['Control'] });
  await expect(flip).toHaveAttribute('aria-pressed', 'false');
  await flip.click({ modifiers: ['Control'] });
  await expect(flip).toHaveAttribute('aria-pressed', 'false');
  const linked = transform.getByRole('checkbox', { name: 'Use Size and Aspect' });
  await linked.uncheck();
  await linked.click({ modifiers: ['Control'] });
  await expect(linked).toBeChecked();
  await add('Lens', .64, .63);
  await button(canvas, 'Fit all').click();
  await connect('Transform', 'Lens');
  await connect('Lens', 'Viewer');
  const lens = node('Lens');
  const gridPath = lens.getByRole('img', { name: 'Lens distortion grid' }).locator('path').first();
  const beforeGrid = await gridPath.getAttribute('d');
  const beforeOutput = (await output()).versionId;
  const distortion = lens.getByRole('spinbutton', { name: 'Distortion', exact: true });
  await distortion.fill('0.75');
  await expect(gridPath).not.toHaveAttribute('d', beforeGrid);
  await distortion.press('Enter');
  await expect.poll(async () => (await output()).versionId).not.toBe(beforeOutput);
  await expect.poll(() => rendered.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual([160, 80]);
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
console.log('Editor Transform PASS:', run);
