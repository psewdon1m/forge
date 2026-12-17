import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'reference-monitor-'));
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(22_000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 1440, height: 950 }));
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, run);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Reference Monitor qualification');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  const api = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.ok(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = (renderEditorOutputs = false) => api('view', { renderEditorOutputs });
  const nodesOf = (space, type) => space.nodes.filter(n => n.content.typeId === type);
  for (const name of ['Reference Monitor', 'Reference Monitor', 'Stop Zone Map Monitor', 'Pipeline']) {
    await chromeCommand(page, 'New node', name);
  }
  const { space } = await view();
  const refs = nodesOf(space, 'forge.reference-monitor');
  assert.equal(refs.length, 2);
  const [ref, second] = refs;
  const asset = JSON.parse(ref.content.payload);
  const selection = { projectId: space.projectId, nodeId: ref.id, versionId: asset.versionId };
  assert.equal(JSON.parse(second.content.payload).versionId, asset.versionId);
  assert.equal(asset.format, 'png');
  const monitor = nodesOf(space, 'forge.stop-zone')[0];
  const pipe = nodesOf(space, 'forge.pipeline')[0];
  const apply = async change => api('apply', { projectId: space.projectId, operationId: randomUUID(),
    baseRevision: (await view()).revision, change });
  const link = (to, portId) => apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: ref.id, portId: 'image' }, target: { nodeId: to.id, portId } });
  await link(monitor, 'media');
  await link(pipe, 'images');

  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  const canvas = page.getByLabel('Space canvas', { exact: true });
  const onNode = (area, id) => area.locator('.react-flow__node[data-id=' + JSON.stringify(id) + ']');
  await page.getByRole('button', { name: 'Fit all', exact: true }).first().click();
  const card = onNode(canvas, ref.id);
  await expect(card.locator('.react-flow__handle.target')).toHaveCount(0);
  await expect(card.locator('.react-flow__handle.source')).toHaveCount(1);
  const size = image => image.evaluate(el => [el.naturalWidth, el.naturalHeight]);
  const preview = card.getByRole('img', { name: 'Reference chart' });
  await expect(preview).toBeVisible();
  await expect.poll(() => size(preview)).toEqual([1920, 1080]);
  await expect(onNode(canvas, monitor.id).getByRole('img', { name: 'Stop Zone Map overlay' })).toBeVisible();
  await openSpaceNode(page, card);
  const plain = page.locator('.reference-monitor-expanded').getByRole('img', { name: 'Reference chart' });
  await expect(plain).toBeVisible();
  await expect.poll(() => size(plain)).toEqual([1920, 1080]);
  const download = path.join(run, 'Reference original.png');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, download);
  assert.equal(await api('downloadAsset', selection), true);
  const png = await readFile(download);
  assert.equal(png.readUInt32BE(16), 1920);
  assert.equal(png.readUInt32BE(20), 1080);
  assert.equal(png[24], 16);
  assert.equal(png[25], 2);
  assert.equal(createHash('sha256').update(png).digest('hex'), asset.sha256);
  console.log('Space preview and Plain show the reference image. Its original PNG is registered once and remains 16-bit.');

  await page.keyboard.press('Escape');
  await openSpaceNode(page, onNode(canvas, pipe.id));
  await chromeCommand(page, 'New node', 'Stop Zone Map Monitor');
  const graph = JSON.parse(nodesOf((await view()).space, 'forge.pipeline')[0].content.payload).canvas;
  const port = graph.elements.find(n => n.kind === 'import');
  const stop = graph.elements.find(n => n.kind === 'stopZone');
  assert.ok(port && stop);
  stop.position = { x: 392, y: 338 };
  graph.lines.push({ id: randomUUID(), from: port.id, to: stop.id, route: 'orthogonal', text: '', sourcePort: 'image' });
  await apply({ kind: 'editEditorCanvas', id: pipe.id, document: graph });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await openSpaceNode(page, onNode(canvas, pipe.id));
  const pipeline = page.getByRole('region', { name: 'Pipeline', exact: true }).last();
  await pipeline.getByRole('button', { name: 'Fit all', exact: true }).click();
  await expect(onNode(pipeline, stop.id).getByRole('img', { name: 'Stop Zone Map overlay' })).toBeVisible();
  const calibration = await page.evaluate(async input => {
    const reply = await window.forge.project.pipelineScopePixels(input);
    if (!reply.ok) throw new Error(reply.error.message);
    try {
      const packet = new DataView(await (await fetch(reply.value.src)).arrayBuffer());
      const width = packet.getUint32(0, true);
      const point = (x, y) => packet.getFloat32(16 + 16 * (y * width + x), true);
      return { magic: packet.getUint32(8, false), middle: point(960, 990), left: point(0, 810),
        right: point(1919, 810), before: point(958, 810), after: point(959, 810) };
    } finally {
      await window.forge.project.releaseImage(reply.value.src);
    }
  }, { projectId: space.projectId, targetId: pipe.id, scopeId: stop.id, sampleMode: 'exposure' });
  assert.equal(calibration.magic, 0x46455831);
  assert.ok(Math.abs(calibration.middle - 30235 / 65535) < 1e-7);
  assert.equal(calibration.left, 0);
  assert.equal(calibration.right, 1);
  assert.ok(calibration.after - calibration.before > .00045 && calibration.after - calibration.before < .0006);
  console.log('Reference Monitor feeds Pipeline. The gray code and adjacent ramp values survive at full precision.');

  const logs = await page.evaluate(async ({ projectId, refId, pipeId, missingVersion, missingScope }) => {
    const project = window.forge.project;
    const first = await project.scopePixels({ projectId, nodeId: refId, versionId: missingVersion, sampleMode: 'exposure' });
    await project.scopePixels({ projectId, nodeId: refId, versionId: missingVersion, sampleMode: 'exposure' });
    const pipeline = await project.pipelineScopePixels({ projectId, targetId: pipeId, scopeId: missingScope, sampleMode: 'exposure' });
    return { first, pipeline };
  }, { projectId: space.projectId, refId: ref.id, pipeId: pipe.id, missingVersion: randomUUID(), missingScope: randomUUID() });
  assert.ok(!logs.first.ok && logs.first.error.correlationId);
  assert.ok(!logs.pipeline.ok && logs.pipeline.error.correlationId);
  await page.keyboard.press('Escape');
  await chromeCommand(page, 'File', 'Logs');
  await page.getByRole('button', { name: 'Image scopes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add Reference Monitor', exact: true })).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Read exposure samples/ })).toHaveCount(1);
  await page.getByRole('button', { name: 'Pipeline', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Read Pipeline exposure samples/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Reference Monitor', exact: true })).toHaveCount(0);
  console.log('Logs separate Space and Pipeline exposure failures and suppress duplicate background errors.');
} finally {
  await app.close();
}
