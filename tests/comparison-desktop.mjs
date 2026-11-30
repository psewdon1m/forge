import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, expectNoticeDetail } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'comparison-media-'));
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });

try {
  await app.evaluate(({ BrowserWindow, dialog }, folder) => {
    BrowserWindow.getAllWindows().find(window => !window.getParentWindow())?.webContents.setBackgroundThrottling(false);
    globalThis.comparisonPicker = [];
    dialog.showOpenDialog = async (_owner, options) =>
      ({ canceled: false, filePaths: options.properties.includes('openDirectory') ? [folder] : globalThis.comparisonPicker });
  }, run);
  const page = await app.firstWindow();
  const button = (area, name) => area.getByRole('button', { name, exact: true });
  const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const back = () => button(page, 'Back').click();
  const invoke = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const value = reply => { assert.equal(reply.ok, true, JSON.stringify(reply.error)); return reply.value; };
  const view = () => invoke('view').then(value);
  const plane = () => page.getByRole('region', { name: 'Comparison', exact: true });
  const menu = () => page.getByRole('region', { name: 'Data Links', exact: true });
  const fit = () => button(page, 'Fit all').click();
  const make = name => chromeCommand(page, 'Add object', 'Add ' + name);
  const apply = async change => {
    const state = await view();
    return invoke('apply', { projectId: state.space.projectId, baseRevision: state.revision, operationId: randomUUID(), change });
  };
  const open = async id => { await fit(); await card(id).press('Enter'); };
  const pick = files => app.evaluate((_electron, files) => { globalThis.comparisonPicker = files; }, files);
  const importFiles = async (names, inside) => {
    await pick(names.map(name => path.join(run, name)));
    await button(page, inside ? 'Import media' : 'Import files').click();
    await expectNoticeDetail(page, 'Import', 'success', `Imported ${names.length} of ${names.length} files.`);
  };

  const plates = await page.evaluate(() => ['#c11', '#26d', '#29875a'].map(color => {
    const canvas = document.createElement('canvas');
    canvas.width = 90;
    canvas.height = 54;
    const context = canvas.getContext('2d');
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(',')[1];
  }));
  const names = ['A.png', 'B.png', 'C.png'];
  const clip = await readFile(path.join(root, 'tests', 'fixtures', 'gallery-video', 'swatches-h264.mp4'));
  const quickTime = Buffer.from(clip);
  const ftyp = quickTime.readUInt32BE(0);
  quickTime.write('qt  ', 8, 'ascii');
  for (let offset = 16; offset < ftyp; offset += 4) quickTime.write('qt  ', offset, 'ascii');
  await Promise.all([
    ...names.map((name, i) => writeFile(path.join(run, name), Buffer.from(plates[i], 'base64'))),
    writeFile(path.join(run, 'notes.txt'), 'A text fixture.'),
    writeFile(path.join(run, 'One.mp4'), clip),
    writeFile(path.join(run, 'Two.mov'), quickTime),
  ]);

  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Comparison qualification');
  await button(page, 'Create project').click();
  await importFiles([...names, 'notes.txt', 'One.mp4']);
  await make('Comparison');
  await make('Gallery');
  const state = await view();
  const projectId = state.space.projectId;
  const node = name => state.space.nodes.find(entry => entry.label === name).id;
  const targetId = node('Comparison');
  const gallery = node('Gallery');
  const cardPreview = card(targetId).getByLabel('Comparison preview');
  const connect = async (from, port, label, target = { id: targetId, title: 'Comparison', port: 'sources', label: 'Media' }) => {
    await chromeCommand(page, 'View', 'Data Links…');
    await menu().getByLabel('Source port').selectOption(from + ':' + port);
    await menu().getByLabel('Target port').selectOption(target.id + ':' + target.port);
    await button(menu(), 'Connect').press('Enter');
    await expect(menu().getByText(label + ' → ' + target.title + ' · ' + target.label, { exact: true })).toBeVisible();
    await button(menu(), 'Close links').click();
  };
  await chromeCommand(page, 'View', 'Data Links…');
  await menu().getByLabel('Source port').selectOption(node('notes.txt') + ':file');
  await expect(menu().getByLabel('Target port').locator(`option[value="${targetId}:sources"]`)).toHaveCount(0);
  await button(menu(), 'Close links').click();
  const rejected = await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: node('notes.txt'), portId: 'file' },
    target: { nodeId: targetId, portId: 'sources' } });
  assert.equal(rejected.error.code, 'LINK_INCOMPATIBLE');

  await connect(node('A.png'), 'file', 'A.png · files');
  await open(targetId);
  const mediaHint = 'Connect at least two media files, directly or through a Gallery or Pool.';
  await expect(plane().getByText(mediaHint)).toBeVisible();
  await back();
  await connect(node('B.png'), 'file', 'B.png · files');
  await connect(node('C.png'), 'file', 'C.png · files');
  await connect(node('One.mp4'), 'file', 'One.mp4 · files');
  await open(targetId);
  const files = plane().getByRole('navigation', { name: 'Comparison files' });
  const stage = plane().locator('.comparison-stage');
  const mode = name => button(plane().getByRole('group', { name: 'Comparison mode' }), name);
  const zoom = () => button(plane(), 'Fit all');
  async function zoomMedia(delta) {
    const bounds = await stage.boundingBox();
    await page.mouse.move(bounds.x + bounds.width * .16, bounds.y + bounds.height * .45);
    await page.mouse.wheel(0, delta);
  }
  const layerTransforms = (surface, element = 'img') => surface.locator('.comparison-layer ' + element).evaluateAll(elements =>
    elements.map(media => {
      const { a, e, f } = new DOMMatrixReadOnly(getComputedStyle(media).transform);
      return { scale: a, x: e, y: f };
    }));
  const resetWithSpace = async () => {
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await expect(zoom()).toHaveText('100%');
  };
  await expect(stage.getByRole('img', { name: 'A · A.png' })).toBeVisible();
  await expect(stage.getByRole('img', { name: 'B · B.png' })).toBeVisible();
  await expect(stage).toHaveAttribute('data-mode', 'sideBySide');
  await expect(stage).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(mode('Side by side')).toHaveCSS('text-decoration-line', 'underline');
  await expect(mode('Side by side')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const slotA = await button(files, 'Choose file A').boundingBox();
  const slotB = await button(files, 'Choose file B').boundingBox();
  assert.equal(slotA.y, slotB.y);
  assert.ok(slotA.x + slotA.width <= slotB.x);
  await expect(button(files, 'A.png')).toHaveCSS('border-top-color', 'rgb(35, 96, 68)');
  await expect(button(files, 'A.png')).toHaveCSS('background-color', 'rgb(237, 244, 239)');
  await expect(button(files, 'B.png')).toHaveCSS('border-top-color', 'rgb(49, 95, 155)');
  await expect(button(files, 'B.png')).toHaveCSS('background-color', 'rgb(237, 243, 250)');
  await expect(zoom()).toHaveText('100%');
  await zoomMedia(-460);
  await expect(zoom()).not.toHaveText('100%');
  await expect.poll(async () => {
    const [a, b] = await layerTransforms(stage);
    return a.scale > 2 && a.scale === b.scale && a.x > 0 && Math.abs(a.x - b.x) < 1;
  }).toBe(true);
  const [beforeDrag] = await layerTransforms(stage);
  await page.mouse.down();
  const zoomedStage = await stage.boundingBox();
  await page.mouse.move(zoomedStage.x + zoomedStage.width * .24, zoomedStage.y + zoomedStage.height * .45);
  await page.mouse.up();
  await expect.poll(async () => (await layerTransforms(stage))[0].x).toBeGreaterThan(beforeDrag.x + 5);
  await resetWithSpace();
  await expect.poll(async () => (await layerTransforms(stage)).every(item => item.scale === 1 && !item.x && !item.y)).toBe(true);
  await button(files, 'One.mp4').click();
  await expect(plane().getByText('Choose two images or two videos.')).toBeVisible();
  await expect(button(files, 'Choose file A')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(files, 'B.png')).toHaveAttribute('aria-pressed', 'true');
  await button(files, 'B.png').click();
  await expect(stage.getByRole('img', { name: 'A · B.png' })).toBeVisible();
  await expect(stage.getByRole('img', { name: 'B · B.png' })).toBeVisible();
  await button(files, 'Choose file A').click();
  await button(files, 'C.png').click();
  await expect(stage.getByRole('img', { name: 'A · C.png' })).toBeVisible();
  await expect(stage.getByRole('img', { name: 'B · B.png' })).toBeVisible();
  await button(files, 'Choose file B').click();
  await button(files, 'C.png').click();
  await expect(stage.getByRole('img', { name: 'A · C.png' })).toBeVisible();
  await button(files, 'A.png').click();
  await expect(stage.getByRole('img', { name: 'B · A.png' })).toBeVisible();
  await expect(button(files, 'Choose file B')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(files, 'A.png')).toHaveCSS('border-top-color', 'rgb(49, 95, 155)');
  await expect(button(files, 'C.png')).toHaveCSS('border-top-color', 'rgb(35, 96, 68)');

  await mode('Horizontal split').click();
  const horizontal = plane().getByRole('slider', { name: 'Horizontal divider' });
  await horizontal.press('Shift+ArrowDown');
  await expect(horizontal).toHaveAttribute('aria-valuenow', '60');
  await mode('Vertical split').click();
  const vertical = plane().getByRole('slider', { name: 'Vertical divider' });
  const divider = await vertical.boundingBox();
  const area = await stage.boundingBox();
  await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * .28, area.y + area.height / 2);
  await page.mouse.up();
  await expect(vertical).toHaveAttribute('aria-valuenow', '28');
  await mode('Opacity').click();
  const slider = plane().getByRole('slider', { name: 'Top file opacity' });
  await expect(slider).toHaveClass('comparison-slider');
  await expect(slider).toHaveCSS('appearance', 'none');
  await slider.press('Home');
  for (let i = 0; i < 3; i++) await slider.press('ArrowRight');
  await expect(stage.locator('.comparison-layer-b')).toHaveCSS('opacity', '0.03');
  for (let i = 0; i < 4; i++) await zoomMedia(-1200);
  await expect(zoom()).toHaveText('6400%');
  await back();
  await fit();
  await expect(cardPreview.locator('.comparison-stage')).toHaveAttribute('data-mode', 'opacity');
  await expect(cardPreview.locator('.comparison-layer-b')).toHaveCSS('opacity', '0.03');
  await expect(cardPreview.getByRole('img', { name: 'A · C.png' })).toBeVisible();
  await expect.poll(async () => (await layerTransforms(cardPreview)).every(item => item.scale === 64)).toBe(true);
  await expect(cardPreview.getByRole('slider')).toHaveCount(0);
  await expect(card(targetId).locator('.react-flow__handle.source')).toHaveCount(0);
  await open(targetId);
  await expect(zoom()).toHaveText('6400%');
  await zoom().click();
  await expect(zoom()).toHaveText('100%');
  await back();

  await open(gallery);
  await importFiles(['A.png', 'One.mp4', 'Two.mov'], true);
  await back();
  await connect(gallery, 'images', 'Gallery · Visuals');
  const links = (await view()).space.links.filter(link => link.target.nodeId === targetId);
  for (const link of links.filter(link => link.source.nodeId !== gallery)) value(await apply({ kind: 'disconnect', id: link.id }));
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await open(targetId);
  await expect(button(files, 'Two.mov')).toBeVisible();
  await expect(button(files, 'C.png')).toHaveCount(0);
  await mode('Side by side').click();
  await expect(stage.locator('video')).toHaveCount(2, { timeout: 20_000 });
  await expect(button(plane(), 'Play comparison')).toBeEnabled({ timeout: 20_000 });
  const timeline = plane().getByRole('slider', { name: 'Comparison playback position' });
  await expect(timeline).toHaveClass('comparison-slider');
  const frames = plane().getByLabel('Frame counter', { exact: true });
  await expect(frames).toBeVisible();
  if (process.env.FORGE_MEDIA_FFMPEG) {
    await timeline.press('Home');
    await expect(frames).toHaveText('Frame 1 / 24');
    await timeline.press('End');
    await expect(frames).toHaveText('Frame 24 / 24');
    await timeline.press('Home');
    await expect(frames).toHaveText('Frame 1 / 24');
  }
  await button(plane(), 'Play comparison').click();
  const clock = () => stage.locator('video').evaluateAll(elements => elements.map(video => video.currentTime));
  await zoomMedia(-450);
  await expect.poll(async () => (await layerTransforms(stage, 'video')).every(item => item.scale > 2)).toBe(true);
  await expect.poll(async () => Math.min(...await clock())).toBeGreaterThan(.08);
  await expect.poll(async () => Math.abs((await clock())[0] - (await clock())[1])).toBeLessThan(.2);
  await plane().locator('.comparison-playback button').evaluate(control => {
    if (control.getAttribute('aria-label') === 'Pause comparison') control.click();
  });
  await stage.focus();
  await resetWithSpace();
  await timeline.press('Home');
  await expect.poll(async () => Math.max(...await clock())).toBeLessThan(.1);
  await back();
  await fit();
  await expect(cardPreview.locator('video')).toHaveCount(2, { timeout: 20_000 });
  await expect.poll(() => cardPreview.locator('video').evaluateAll(elements =>
    elements.every(video => video.muted && !video.controls && !video.paused)), { timeout: 20_000 }).toBe(true);
  const collection = links.find(link => link.source.nodeId === gallery);
  const catalog = value(await invoke('comparisonMedia', { projectId, targetId, linkId: collection.id }));
  assert.deepEqual(catalog.items.map(item => item.format), ['png', 'mp4', 'mov']);
  if (process.env.FORGE_MEDIA_FFMPEG) {
    for (const [extension, codec] of [['mov', 'prores_ks'], ['mkv', 'libvpx-vp9']]) {
      execFileSync(process.env.FORGE_MEDIA_FFMPEG, ['-hide_banner', '-loglevel', 'error', '-threads', '1',
        '-i', path.join(run, 'One.mp4'), '-an', '-c:v', codec, '-threads', '1', path.join(run, 'Alternative.' + extension)],
      { windowsHide: true });
    }
    await open(gallery);
    await importFiles(['Alternative.mov', 'Alternative.mkv'], true);
    await back();
    await open(targetId);
    await button(files, 'Choose file A').click();
    await button(files, 'Alternative.mov').click();
    await button(files, 'Choose file B').click();
    await button(files, 'Alternative.mkv').click();
    await expect(button(plane(), 'Play comparison')).toBeEnabled({ timeout: 25_000 });
    await expect(stage.getByLabel('A · Alternative.mov', { exact: true }).locator('video')).toBeVisible();
    await expect(stage.getByLabel('B · Alternative.mkv', { exact: true }).locator('video')).toBeVisible();
    await button(plane(), 'Play comparison').click();
    await expect.poll(async () => Math.min(...await clock())).toBeGreaterThan(.08);
    await back();
  }

  await importFiles(['Two.mov']);
  await make('Pool');
  const poolState = await view();
  const pool = poolState.space.nodes.find(entry => entry.label === 'Pool').id;
  const secondVideo = poolState.space.nodes.find(entry => entry.label === 'Two.mov').id;
  const poolInput = { id: pool, title: 'Pool', port: 'assets', label: 'Assets' };
  value(await apply({ kind: 'disconnect', id: collection.id }));
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await connect(node('One.mp4'), 'file', 'One.mp4 · files', poolInput);
  await connect(pool, 'out', 'Pool · Output');
  await fit();
  await expect(cardPreview.getByText(mediaHint)).toBeVisible();
  await connect(secondVideo, 'file', 'Two.mov · files', poolInput);
  await expect(cardPreview.locator('video')).toHaveCount(2, { timeout: 20_000 });
  await open(targetId);
  await expect(button(files, 'One.mp4')).toBeVisible();
  await expect(button(files, 'Two.mov')).toBeVisible();
  await expect(button(plane(), 'Play comparison')).toBeEnabled({ timeout: 20_000 });
  await timeline.press('Home');
  await button(plane(), 'Play comparison').click();
  await expect.poll(async () => Math.min(...await clock())).toBeGreaterThan(.08);
  await back();

  await connect(gallery, 'images', 'Gallery · Visuals', poolInput);
  const poolLink = (await view()).space.links.find(link => link.source.nodeId === pool && link.target.nodeId === targetId);
  assert.equal(poolLink.dataType, 'FileCollection');
  await open(targetId);
  await expect(button(files, 'A.png')).toBeVisible();
  await expect(button(files, 'One.mp4')).toHaveCount(1);
  await expect(button(files, 'Two.mov')).toHaveCount(1);
  console.log('Comparison media, input changes, layouts, Pool sources and live video PASS:', run);
} finally {
  await app.close();
}
