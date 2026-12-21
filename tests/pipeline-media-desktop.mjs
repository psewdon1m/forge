import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'pipeline-media-'));
const filenames = ['Source.png', 'Other.png', 'Clip A.mp4', 'Clip B.mp4'];
const files = filenames.map(name => path.join(run, name));
const ffmpeg = process.env.FORGE_MEDIA_FFMPEG;
assert(ffmpeg, 'Set the path to the qualification FFmpeg.');
for (const [index, file] of files.slice(2).entries()) {
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=' + (index ? 'blue' : 'red') + ':size=160x96:rate=12',
    '-f', 'lavfi', '-i', 'sine=frequency=' + (index ? 880 : 440), '-t', '3', '-threads', '1', '-pix_fmt', 'yuv420p',
    '-c:v', 'libx264', '-c:a', 'aac', file], { windowsHide: true });
}

const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  const button = (owner, name) => owner.getByRole('button', { name, exact: true });
  const selectFiles = inputs => app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, inputs);
  const api = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const value = reply => {
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => api('view').then(value);
  const images = await page.evaluate(() => ['red', 'blue'].map(color => {
    const canvas = document.createElement('canvas');
    canvas.width = 100; canvas.height = 60;
    const context = canvas.getContext('2d');
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(',')[1];
  }));
  await Promise.all(images.map((image, index) => writeFile(files[index], Buffer.from(image, 'base64'))));
  await selectFiles([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Pipeline media qualification');
  await button(page, 'Create project').click();
  await selectFiles(files);
  await button(page, 'Import files').click();
  await expect.poll(async () => (await view()).space.nodes.length).toBe(4);
  await chromeCommand(page, 'New node', 'Pipeline');
  const initial = await view();
  const projectId = initial.space.projectId;
  const pipeline = initial.space.nodes.find(node => node.content.typeId === 'forge.pipeline');
  const assets = Object.fromEntries(initial.space.nodes.filter(node => node.content.asset)
    .map(node => [node.content.asset.name, node.id]));
  const apply = async change => api('apply', { projectId, baseRevision: (await view()).revision, operationId: randomUUID(), change });
  const connect = (name, input, output = 'files') => apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: assets[name], portId: output }, target: { nodeId: pipeline.id, portId: input } });
  value(await connect('Source.png', 'images', 'images'));
  value(await connect('Other.png', 'mediaA', 'images'));
  value(await connect('Clip B.mp4', 'mediaB'));

  const document = JSON.parse(pipeline.content.payload).canvas;
  const importId = document.elements.find(node => node.kind === 'import').id;
  const exportId = document.elements.find(node => node.kind === 'export').id;
  const stage = (kind, x, y, width = 434, height = 324) => ({ id: randomUUID(), kind, position: { x, y }, width, height, text: '' });
  const crop = { ...stage('crop', 406, 20), crop: { top: 0, right: 0, bottom: 0, left: 0, rotation: 0 } };
  const viewer = stage('view', 893, 20);
  const comparison = stage('view', 1370, 20);
  const audio = ['frequencySpectrum', 'spectrogram', 'audioWaveform', 'oscilloscope'].map((kind, index) =>
    stage(kind, (index % 2) * 551 + 406, Math.floor(index / 2) * 431 + 419, 505, 390));
  const imageMonitors = ['wavelength', 'histogram', 'vectorscope', 'rgbParade', 'waveform', 'wavelength'].map((kind, index) =>
    stage(kind, (index % 3) * 551 + 406, Math.floor(index / 3) * 431 + 1281, 505, 390));
  const wired = (from, to, sourcePort = 'image', targetPort) => ({ id: randomUUID(), from, to, sourcePort, targetPort, text: '', route: 'orthogonal' });
  const graph = { ...document,
    elements: [...document.elements.map(item => item.kind === 'export' ? { ...item, position: { x: 405, y: -125 } } : item),
      crop, viewer, comparison, ...audio, ...imageMonitors],
    lines: [wired(importId, crop.id), wired(crop.id, exportId), wired(importId, viewer.id), wired(crop.id, viewer.id, 'image', 'reference'),
      wired(importId, comparison.id, 'mediaA'), wired(importId, comparison.id, 'mediaB', 'reference'),
      ...imageMonitors.map((item, index) => index < 2 ? wired(crop.id, item.id) : wired(importId, item.id, 'mediaB')),
      ...audio.map(item => wired(importId, item.id, 'mediaB', 'audio'))],
  };
  const invalid = await apply({ kind: 'editEditorCanvas', id: pipeline.id, document: { ...graph,
    lines: [...graph.lines.slice(0, -1), wired(importId, audio[3].id, 'image', 'audio')],
  } });
  assert.equal(invalid.error?.code, 'EDITOR_GRAPH');
  value(await apply({ kind: 'editEditorCanvas', id: pipeline.id, document: graph }));
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  const card = page.locator('.react-flow__node[data-id="' + pipeline.id + '"]');
  await expect(card.locator('.react-flow__handle.target')).toHaveCount(3);
  await openSpaceNode(page, card);
  const canvas = page.getByRole('region', { name: 'Pipeline', exact: true });
  const node = id => canvas.locator('.react-flow__node[data-id="' + id + '"]');
  await button(canvas, 'Fit all').click();
  const cropNode = node(crop.id);
  await button(cropNode, 'Crop & rotate').click();
  await expect(cropNode.getByLabel('Crop frame', { exact: true })).toBeVisible();
  await expect(cropNode.getByText('100 px', { exact: true })).toBeVisible();
  await cropNode.getByLabel('Rotation angle').fill('90');
  await cropNode.getByLabel('Rotation angle').press('Enter');
  // The first Enter commits the edited angle. Enter on the framing surface applies the crop.
  if (await button(cropNode, 'Apply crop').count()) await button(cropNode, 'Apply crop').click();
  await expect.poll(async () => JSON.parse((await view()).space.nodes.find(item => item.id === pipeline.id).content.payload)
    .canvas.elements.find(item => item.id === crop.id).crop.rotation).toBe(90);
  const imageViewer = node(viewer.id);
  const mode = imageViewer.getByLabel('Viewer mode');
  await mode.selectOption('vertical');
  await expect(imageViewer.getByRole('slider', { name: 'Vertical divider' })).toBeVisible();
  const rendered = imageViewer.locator('.comparison-layer-b img');
  await expect.poll(() => rendered.evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([60, 100]);
  await mode.selectOption('horizontal');
  await expect(imageViewer.getByRole('slider', { name: 'Horizontal divider' })).toBeVisible();
  await mode.selectOption('opacity');
  await expect(imageViewer.getByRole('slider', { name: 'Top file opacity' })).toBeEnabled();
  await mode.selectOption('sideBySide');
  await expect(imageViewer.locator('.comparison-stage img')).toHaveCount(2);

  const player = node(comparison.id);
  const playerMode = player.getByLabel('Viewer mode');
  await expect(playerMode).toBeEnabled();
  await expect(player.locator('img[alt="Other.png"]')).toBeVisible();
  await expect(player.getByLabel('Viewer input')).toBeEnabled();
  await player.getByLabel('Viewer input').selectOption('1');
  await expect(button(player, 'Play comparison')).toBeEnabled({ timeout: 25_000 });
  await playerMode.selectOption('sideBySide');
  const still = player.locator('.comparison-layer-a img');
  const video = player.locator('.comparison-layer-b video');
  const timeline = player.getByRole('slider', { name: 'Comparison playback position' });
  await expect(still).toBeVisible();
  await expect(video).toBeVisible();
  await expect(timeline).toBeEnabled();
  const stillSource = await still.getAttribute('src');
  await timeline.press('End');
  await expect.poll(() => video.evaluate(video => video.currentTime)).toBeCloseTo(3);
  await expect(player.getByLabel('Frame counter')).toHaveAttribute('title', /^File B · .* fps$/);
  await expect(still).toHaveAttribute('src', stillSource);
  await timeline.press('Home');
  await playerMode.selectOption('vertical');
  await expect(player.getByRole('slider', { name: 'Vertical divider' })).toBeVisible();
  await playerMode.selectOption('horizontal');
  await expect(player.getByRole('slider', { name: 'Horizontal divider' })).toBeVisible();
  await playerMode.selectOption('opacity');
  await expect(player.getByRole('slider', { name: 'Top file opacity' })).toBeEnabled();
  await button(player, 'Play comparison').click();
  await expect.poll(() => video.evaluate(video => video.currentTime)).toBeGreaterThan(.2);
  await button(player, 'Pause comparison').click();
  for (const scope of audio) {
    await expect(node(scope.id).locator('canvas')).toBeVisible();
    await expect(node(scope.id)).toContainText('Clip B.mp4', { timeout: 35_000 });
  }
  const [stageWavelength, stageHistogram, ...mediaMonitors] = imageMonitors.map(scope => node(scope.id));
  const wavelengthStats = stageWavelength.locator('.wavelength-statistics');
  const [sampleCount, percentFull] = await page.evaluate(() => [
    new Intl.NumberFormat().format(6_000), new Intl.NumberFormat(undefined, { style: 'percent' }).format(1),
  ]);
  await expect(wavelengthStats.getByText(`Preview · ${sampleCount} / ${sampleCount} pixels`, { exact: true })).toBeVisible();
  await expect(wavelengthStats.getByText(`Peak 610 nm · ${sampleCount} samples · ${percentFull}`, { exact: true })).toBeVisible();
  await expect(stageHistogram.locator('.space-scope-status')).toContainText('60 × 100');
  for (const mediaMonitor of mediaMonitors) {
    await expect(mediaMonitor.locator('.space-scope-status')).toContainText('Clip B.mp4');
    await expect(mediaMonitor.locator('canvas[data-render-backend], canvas[data-analysis-backend]')).toBeVisible();
  }
  const videoWavelength = mediaMonitors.at(-1);
  await button(videoWavelength, 'Video controls').click();
  await expect(videoWavelength.getByRole('slider', { name: 'Seek video' })).toBeEnabled();
  await videoWavelength.locator('video').evaluate(video => { video.currentTime = 1; });
  await expect(videoWavelength.locator('.space-scope-status')).toContainText(/0:01\./);
  await videoWavelength.locator('video').evaluate(video => video.play());
  await expect.poll(() => videoWavelength.locator('video').evaluate(video => video.currentTime)).toBeGreaterThan(1.4);
  await expect(videoWavelength.locator('canvas')).toHaveAttribute('data-analysis-backend', /^(gpu|cpu)$/);
  await videoWavelength.locator('video').evaluate(video => video.pause());
  await button(page, 'Back').click();
  value(await connect('Clip A.mp4', 'mediaA'));
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await openSpaceNode(page, card);
  await button(canvas, 'Fit all').click();
  await player.getByLabel('Viewer mode').selectOption('sideBySide');
  await expect(player.locator('video')).toHaveCount(2);
  await button(player, 'Play comparison').click({ timeout: 25_000 });
  await expect.poll(async () => player.locator('video').evaluateAll(videos =>
    videos.every(video => video.currentTime > .3) && Math.abs(videos[0].currentTime - videos[1].currentTime) < .2)).toBe(true);
  await button(player, 'Pause comparison').click();
  await expect(imageViewer.getByLabel('Viewer mode')).toHaveValue('sideBySide');
  console.log('Pipeline Viewer, Crop, image and media monitor routing, and four audio monitors PASS. Evidence: ' + run);
} catch (error) {
  const page = await app.firstWindow();
  await page.screenshot({ path: path.join(run, 'failure.png') });
  console.error('Pipeline media failure screenshot: ' + path.join(run, 'failure.png'));
  throw error;
} finally {
  await app.close();
}
