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
const run = await mkdtemp(path.join(parent, 'editor-monitor-media-'));
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });

try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(25_000);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setBounds({ width: 1450, height: 1000 });
    window.webContents.setBackgroundThrottling(false);
  });
  const choose = filePaths => app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, filePaths);
  const api = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.ok(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => api('view', { renderEditorOutputs: false });
  const button = (area, name) => area.getByRole('button', { name, exact: true });
  const canvas = page.getByLabel('Space canvas', { exact: true });
  const card = id => canvas.locator('.react-flow__node[data-id=' + JSON.stringify(id) + ']');
  const menu = page.getByRole('region', { name: 'Data Links', exact: true });
  const monitors = ['False Color', 'Stop Zone Map', 'Zebra', 'Histogram', 'Vectorscope', 'RGB Parade', 'Waveform']
    .map(name => name + ' Monitor');
  const source = path.join(run, 'Photo.png');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fa5010';
    context.fillRect(0, 0, 24, 64);
    context.fillStyle = '#606060';
    context.fillRect(24, 0, 72, 64);
    return canvas.toDataURL().split(',')[1];
  });
  await writeFile(source, Buffer.from(png, 'base64'));
  const video = path.join(root, 'tests', 'fixtures', 'gallery-video', 'swatches-h264.mp4');

  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Editor monitor qualification');
  await button(page, 'Create project').click();
  await choose([source, video]);
  await button(page, 'Import files').click();
  await expect.poll(async () => (await view()).space.nodes.length).toBe(2);
  for (const name of ['Editor', 'Comparison', ...monitors]) await chromeCommand(page, 'New node', name);
  const { space } = await view();
  const projectId = space.projectId;
  const node = name => space.nodes.find(entry => entry.label === name);
  const editor = node('Editor');
  const photo = node('Photo.png');
  const clip = node('swatches-h264.mp4');
  const selection = asset => ({ projectId, nodeId: editor.id, versionId: asset.content.asset.versionId });

  const link = async (from, port, to, input) => {
    const state = await view();
    return api('apply', { projectId, baseRevision: state.revision, operationId: randomUUID(), change: {
      kind: 'connect', id: randomUUID(), source: { nodeId: from.id, portId: port },
      target: { nodeId: to.id, portId: input },
    } });
  };
  const reloadGraph = () => chromeCommand(page, 'File', 'Revert to Saved Project…');
  const status = name => card(node(name).id).locator('.space-scope-status');
  const fit = () => button(page, 'Fit all').click();
  const allShow = async (format, dimensions) => {
    await fit();
    for (const name of monitors) {
      await expect(status(name), name).toContainText(format);
      await expect(status(name), name).toContainText(dimensions);
      const target = card(node(name).id).locator('.react-flow__handle.target[data-handleid="media"]');
      await expect(target, name).toBeVisible();
    }
  };

  await link(photo, 'file', editor, 'files');
  await link(editor, 'files', node('Comparison'), 'sources');
  const comparison = (await view()).space.links.find(item => item.target.nodeId === node('Comparison').id);
  const comparisonOutput = async () => (await api('comparisonMedia', {
    projectId, targetId: comparison.target.nodeId, linkId: comparison.id,
  })).items[0].versionId;
  await reloadGraph();
  for (const name of monitors) {
    await chromeCommand(page, 'View', 'Data Links…');
    await menu.getByLabel('Source port').selectOption(editor.id + ':files');
    await menu.getByLabel('Target port').selectOption(node(name).id + ':media');
    await button(menu, 'Connect').press('Enter');
    await expect(menu.getByText('Editor · Files → ' + name + ' · Media', { exact: true })).toBeVisible();
    await button(menu, 'Close links').click();
  }
  await allShow('Photo.png', '96 × 64');

  const photoSelection = selection(photo);
  const photoOutput = await api('liveEditorUpdate', { ...photoSelection, change: {
    kind: 'media', recipe: { left: .25, exposure: .5 },
  } });
  assert.notEqual(photoOutput.asset.versionId, photoSelection.versionId);
  await allShow('Photo.png', '72 × 64');
  assert.equal(await comparisonOutput(), photoOutput.asset.versionId);
  const photoPixels = await page.evaluate(async input => {
    const api = window.forge.project;
    const reply = await api.scopePixels(input);
    if (!reply.ok) throw new Error(reply.error.message);
    try {
      const bytes = await (await fetch(reply.value.src)).arrayBuffer();
      const header = new DataView(bytes);
      return { width: header.getUint32(0, true), sample: [...new Uint8Array(bytes, 8, 3)] };
    } finally {
      await api.releaseImage(reply.value.src);
    }
  }, { ...photoSelection, versionId: photoOutput.asset.versionId });
  assert.equal(photoPixels.width, 72);
  assert.ok(photoPixels.sample.every(value => value > 105));
  assert.equal(new Set(photoPixels.sample).size, 1);

  const existing = (await view()).space.links.find(item => item.target.nodeId === editor.id);
  let state = await view();
  await api('apply', { projectId, baseRevision: state.revision, operationId: randomUUID(),
    change: { kind: 'disconnect', id: existing.id },
  });
  await link(clip, 'file', editor, 'files');
  await reloadGraph();
  await fit();
  await expect(status('Histogram Monitor')).toContainText(/swatches-h264\.mp4.*\d+ × \d+/);
  const [, width, height] = (await status('Histogram Monitor').textContent()).match(/(\d+) × (\d+)/);
  await allShow('swatches-h264.mp4', width + ' × ' + height);
  const clipSelection = selection(clip);
  await api('liveEditorUpdate', { ...clipSelection, change: { kind: 'media', recipe: { left: .25, exposure: -.4 } } });
  await expect(status('Histogram Monitor')).toContainText(width + ' × ' + height);
  const clipOutput = await api('liveEditorUpdate', { ...clipSelection, change: { kind: 'renderVideo' } });
  assert.notEqual(clipOutput.asset.versionId, clipSelection.versionId);
  const cropped = Math.floor(Number(width) * .75);
  await allShow('swatches-h264.mp4', cropped + ' × ' + height);
  assert.equal(await comparisonOutput(), clipOutput.asset.versionId);

  await openSpaceNode(page, card(node('Histogram Monitor').id));
  const histogram = page.locator('.space-scope-expanded');
  await button(histogram, 'Video controls').click();
  const player = histogram.locator('video');
  await expect(player).toBeAttached();
  await expect.poll(() => player.evaluate(video => video.videoWidth)).toBe(cropped);
  await player.evaluate(video => { video.currentTime = Math.min(.5, video.duration / 2); });
  await expect(histogram.locator('.space-scope-status')).toContainText(/0:00\.[1-9]\d{2}/);
  state = await view();
  assert.equal(state.space.links.filter(item => item.source.nodeId === editor.id && item.target.portId === 'media').length, 7);
  console.log('All seven monitors followed the edited photo and rendered video. Histogram playback and seeking PASS:', run);
} finally {
  await app.close();
}
