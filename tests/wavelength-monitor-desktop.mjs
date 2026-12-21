import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'wavelength-'));
const photo = path.join(run, 'wavelength-patches.png');
const video = path.join(root, 'tests', 'fixtures', 'gallery-video', 'swatches-vp9.webm');
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });

try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  const png = await app.evaluate(({ nativeImage, dialog }, { run, photo, video }) => {
    dialog.showOpenDialog = async (_window, options) =>
      ({ canceled: false, filePaths: options.properties.includes('openFile') ? [photo, video] : [run] });
    const colors = [[0, 0, 255, 255], [0, 255, 0, 255], [0, 255, 255, 255], [255, 0, 255, 255],
      [128, 128, 128, 255], [0, 0, 0, 255], [7, 8, 7, 255], [0, 0, 0, 0]];
    const pixels = Buffer.alloc(512 * 256 * 4);
    const row = Buffer.from(colors.flatMap(color => Array.from({ length: 64 }, () => color).flat()));
    for (let y = 0; y < 256; y++) row.copy(pixels, y * row.length);
    return nativeImage.createFromBitmap(pixels, { width: 512, height: 256 }).toPNG().toString('base64');
  }, { run, photo, video });
  await writeFile(photo, Buffer.from(png, 'base64'));
  const api = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.ok(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => api('view', { renderEditorOutputs: false });
  async function apply(change) {
    const { space, revision } = await view();
    return api('apply', { projectId: space.projectId, operationId: randomUUID(), baseRevision: revision, change });
  }
  const button = name => page.getByRole('button', { name, exact: true });
  const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const scope = () => page.locator('.plain-content > .wavelength-scope');
  const stats = monitor => monitor.locator('.wavelength-statistics');
  const count = (monitor, label) => stats(monitor).locator('dt').filter({ hasText: new RegExp('^' + label + '$') })
    .locator('..').locator('dd').textContent().then(text => Number(text.split(' · ')[0].replace(/\D/g, '')));
  const totals = async (monitor, mode) => {
    const content = await stats(monitor).locator('span').first().textContent();
    if (!content?.startsWith(mode)) return [];
    return content.split(' · ')[1].replace(/[^0-9/]/g, '').split('/').map(Number);
  };
  async function reloadSpace() {
    await chromeCommand(page, 'File', 'Revert to Saved Project…');
    const dialog = page.getByRole('dialog', { name: 'Revert to Saved Project?' });
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Revert project', exact: true }).click();
    await expect(button('Import files')).toBeEnabled();
  }
  const connect = (from, to) => ({ kind: 'connect', id: randomUUID(),
    source: { nodeId: from, portId: 'file' }, target: { nodeId: to, portId: 'media' } });

  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Wavelength qualification');
  await button('Create project').click();
  await expect(page.getByLabel('Space canvas')).toBeVisible();
  await button('Import files').click();
  await expect.poll(async () => (await view()).space.nodes.filter(node => node.content.kind === 'asset').length).toBe(2);
  await chromeCommand(page, 'New node', 'Wavelength Monitor');
  await chromeCommand(page, 'New node', 'Pipeline');
  const { nodes } = (await view()).space;
  const monitor = nodes.find(node => node.content.typeId === 'forge.wavelength');
  const pipeline = nodes.find(node => node.content.typeId === 'forge.pipeline');
  const picture = nodes.find(node => node.content.asset?.name === path.basename(photo));
  const clip = nodes.find(node => node.content.asset?.name === path.basename(video));
  const imageLink = connect(picture.id, monitor.id);
  await apply(imageLink);

  const frameId = randomUUID(), pipelineScopeId = randomUUID();
  const canvas = JSON.parse(pipeline.content.payload).canvas;
  canvas.elements.push(
    { id: frameId, kind: 'frame', text: '', position: { x: 80, y: 180 },
      width: 320, height: 280, frame: { width: 1800, height: 480 } },
    { id: pipelineScopeId, kind: 'wavelength', text: '', position: { x: 520, y: 120 }, width: 480, height: 500 },
  );
  canvas.lines.push({ id: randomUUID(), from: frameId, to: pipelineScopeId, sourcePort: 'image', route: 'orthogonal', text: '' });
  await apply({ kind: 'editEditorCanvas', id: pipeline.id, document: canvas });
  await reloadSpace();
  await button('Fit all').click();
  await openSpaceNode(page, card(monitor.id));
  await expect.poll(() => totals(scope(), 'Preview')).toEqual([65536, 131072]);
  await scope().getByLabel('Analysis', { exact: true }).hover();
  await expect(page.getByRole('tooltip')).toContainText('at full resolution on the CPU');
  await scope().getByLabel('Analysis', { exact: true }).selectOption('exact');
  await expect.poll(() => totals(scope(), 'Exact'), { timeout: 30_000 }).toEqual([131072, 131072]);
  for (const [label, expected] of [['Spectral', 65536], ['Neutral', 16384], ['Purples', 16384], ['Undefined', 16384], ['Excluded', 16384]]) {
    assert.equal(await count(scope(), label), expected, label);
  }
  await scope().getByLabel('Weighting', { exact: true }).selectOption('luminance');
  await expect(stats(scope()).getByText(/^Peak 570 nm/)).toBeVisible();
  const peak = await stats(scope()).getByText(/^Peak 570 nm/).textContent();
  await scope().getByRole('button', { name: 'Plot settings', exact: true }).click();
  await scope().getByLabel('Smooth plot').check();
  assert.equal(await stats(scope()).getByText(/^Peak 570 nm/).textContent(), peak);
  await scope().getByLabel('Minimum luminance (%)', { exact: true }).fill('0.5');
  await expect.poll(() => count(scope(), 'Undefined')).toBe(32768);
  await scope().getByRole('button', { name: 'Analysis area', exact: true }).click();
  const picker = scope().getByLabel('Drag to select a region or click to inspect a pixel');
  await picker.click({ position: { x: 3, y: 3 } });
  await expect(scope().getByLabel('Selected pixel')).toContainText(/RGB 255, 0, 0 · 611\.4 nm/);
  const bounds = await picker.boundingBox();
  await page.mouse.move(bounds.x + 2, bounds.y + 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .1, bounds.y + bounds.height * .9, { steps: 7 });
  await page.mouse.up();
  await expect(stats(scope()).getByText(/^Outside area/)).toBeVisible();
  await expect.poll(() => count(scope(), 'Excluded')).toBe(0);
  await scope().getByRole('button', { name: 'Full frame', exact: true }).click();
  await expect.poll(() => totals(scope(), 'Exact')).toEqual([131072, 131072]);
  await button('Back').click();
  await button('Fit all').click();

  await openSpaceNode(page, card(pipeline.id));
  await expect(card(pipelineScopeId).getByLabel('Dominant wavelength distribution')).toBeVisible();
  const inner = card(pipelineScopeId).getByLabel('Wavelength Monitor');
  const pipelineFull = 1800 * 480;
  await expect.poll(async () => {
    const [sampled, available] = await totals(inner, 'Preview');
    return sampled === 65536 && available > sampled && available < pipelineFull;
  }).toBe(true);
  await inner.getByLabel('Analysis', { exact: true }).selectOption('exact');
  await expect.poll(() => totals(inner, 'Exact'), { timeout: 30_000 }).toEqual([pipelineFull, pipelineFull]);
  await expect.poll(async () => {
    const response = await page.evaluate(() => window.forge.project.logsPage({ before: null, query: 'Wavelength Monitor · Exact on CPU' }));
    return response.value?.rows.map(row => [row.component, row.details?.monitorKind]).sort();
  }).toEqual([['Image scopes', 'wavelength'], ['Pipeline', 'wavelength']]);
  await button('Back').click();

  await apply({ kind: 'disconnect', id: imageLink.id });
  await apply(connect(clip.id, monitor.id));
  await reloadSpace();
  await button('Fit all').click();
  await openSpaceNode(page, card(monitor.id));
  await expect(scope().locator('.space-scope-status')).toContainText(path.basename(video));
  await scope().getByRole('button', { name: 'Video controls', exact: true }).click();
  const player = scope().locator('video');
  await player.evaluate(async video => {
    if (video.readyState < 2) await new Promise(resolve => video.addEventListener('loadeddata', resolve, { once: true }));
    video.currentTime = Math.min(.6, video.duration / 2);
  });
  await expect.poll(async () => {
    const text = await stats(scope()).locator('span').first().textContent();
    return Number(text.match(/0:00\.(\d{3})/)?.[1] ?? 0);
  }).toBeGreaterThan(150);
  console.log('Wavelength monitor PASS on Space image and video and full-resolution Pipeline output:', run);
} finally {
  await app.close();
}
