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
const run = await mkdtemp(path.join(parent, 'pipeline-components-'));
const installedProfile = process.env.FORGE_QUALIFIED_PIPELINE_COMPONENTS_PROFILE;
const photo = process.env.FORGE_QUALIFIED_PIPELINE_COMPONENTS_PHOTO;
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: installedProfile ?? path.join(run, 'Profile'),
} });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 1350, height: 920 }));
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const choose = files => app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, files);
  const reply = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const value = result => { assert(result.ok, JSON.stringify(result.error)); return result.value; };
  const api = async (method, input) => value(await reply(method, input));
  const view = () => api('view', { renderEditorOutputs: false });

  const pixels = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0, 0, 160, 96);
    gradient.addColorStop(0, '#000000');
    gradient.addColorStop(1, '#ffffff');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 160, 96);
    ctx.fillStyle = '#ca2626';
    ctx.fillRect(40, 24, 70, 46);
    return canvas.toDataURL().split(',')[1];
  });
  const image = photo ?? path.join(run, 'Source.png');
  if (!photo) await writeFile(image, Buffer.from(pixels, 'base64'));
  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Pipeline component qualification');
  await button(page, 'Create project').click();
  await choose([image]);
  await button(page, 'Import files').click();
  await expect.poll(async () => (await view()).space.nodes.length).toBe(1);
  await chromeCommand(page, 'Add object', 'Add Pipeline');
  const { space } = await view();
  const projectId = space.projectId;
  const source = space.nodes.find(node => node.content.asset);
  const pipeline = space.nodes.find(node => node.content.typeId === 'forge.pipeline');
  const apply = async change => api('apply', { projectId, operationId: randomUUID(), baseRevision: (await view()).revision, change });
  await apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: source.id, portId: 'images' }, target: { nodeId: pipeline.id, portId: 'images' } });

  const graph = JSON.parse(pipeline.content.payload).canvas;
  const importId = graph.elements.find(item => item.kind === 'import').id;
  const exportId = graph.elements.find(item => item.kind === 'export').id;
  const stage = (kind, x, component) => ({
    kind, id: randomUUID(), position: { x, y: 140 }, height: 500, width: 328, text: '', component,
  });
  const auto = stage('autoMask', 420, { kind: 'autoMask' });
  const sam = stage('selectObject', 780, { kind: 'selectObject', prompt: 'dog', points: [], candidate: 0 });
  const parallax = stage('parallax', 1140, { kind: 'parallax', strength: 0.08, x: 0.4, y: 0 });
  const line = (from, to, sourcePort = 'image', targetPort) => ({
    from, to, id: randomUUID(), route: 'orthogonal', text: '', sourcePort, targetPort,
  });
  graph.elements = [...graph.elements.map(item => item.id === exportId
    ? { ...item, position: { x: 1140, y: 670 } } : item), auto, sam, parallax];
  graph.lines = [line(importId, auto.id), line(importId, sam.id), line(importId, parallax.id),
    line(parallax.id, exportId), ...installedProfile ? [] : [line(importId, parallax.id, 'image', 'depth')]];
  await apply({ kind: 'editEditorCanvas', id: pipeline.id, document: graph });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await openSpaceNode(page, page.locator('.react-flow__node[data-id=' + JSON.stringify(pipeline.id) + ']'));
  const canvas = page.getByRole('region', { name: 'Pipeline', exact: true });
  const node = id => canvas.locator('.react-flow__node[data-id=' + JSON.stringify(id) + ']');
  await button(canvas, 'Fit all').click();
  await expect(node(auto.id).locator('[data-handleid="mask"]')).toHaveCount(1);
  await expect(node(parallax.id).locator('[data-handleid="depth"]')).toHaveCount(2);

  const selectedForeground = id => node(id).getByAltText("Selected foreground");
  const coverage = async id => selectedForeground(id).evaluate(async image => {
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, 128, 128);
    const rgba = context.getImageData(0, 0, 128, 128).data;
    let opaque = 0;
    let clear = 0;
    let sample;
    for (let pixel = 0; pixel < 128 * 128; pixel++) {
      if (rgba[pixel * 4 + 3] > 200) {
        opaque++;
        if (!sample || Math.abs(pixel % 128 - 64) + Math.abs(Math.floor(pixel / 128) - 64) < sample.distance) {
          const x = pixel % 128;
          const y = Math.floor(pixel / 128);
          sample = { x: (x + 0.5) / 128, y: (y + 0.5) / 128, distance: Math.abs(x - 64) + Math.abs(y - 64) };
        }
      }
      if (rgba[pixel * 4 + 3] < 20) clear++;
    }
    return { opaque, clear, sample };
  });
  let dog;
  if (!installedProfile) {
    await button(node(auto.id), 'Run').click();
    const settings = page.getByRole('region', { name: 'BiRefNet v2' });
    await expect(settings).toHaveAttribute('data-selected', 'true');
    await expect(settings.getByRole('button', { name: 'License' })).toBeVisible();
    await button(page, 'Back to Pipeline').click();
    await expect(node(auto.id)).toBeVisible();
    console.log('Missing model opens its Settings entry and returns to Pipeline.');
  } else {
    const components = await api('pipelineComponentsStatus');
    assert.equal(components.filter(component => component.state === 'installed').length, 3);
    await button(node(auto.id), 'Run').click();
    await expect(selectedForeground(auto.id)).toBeVisible({ timeout: 120_000 });
    const autoMask = await coverage(auto.id);
    assert(autoMask.opaque > 10 && autoMask.clear > 10, 'BiRefNet real input must contain both foreground and background');
    console.log('BiRefNet photo mask contains foreground and background.');
    await button(node(sam.id), 'Run').click();
    await expect(selectedForeground(sam.id)).toBeVisible({ timeout: 120_000 });
    dog = await coverage(sam.id);
    assert(dog.opaque > 10 && dog.clear > 10, 'SAM text must select a real dog');
    console.log('SAM 3 text selected a dog in the photograph.');
  }
  await button(node(parallax.id), 'Preview depth').click();
  const preview = node(parallax.id).getByRole('img', { name: 'Interactive parallax preview. Click to keep this viewpoint.' });
  await expect(preview).toBeVisible({ timeout: 120_000 });
  await expect.poll(() => preview.evaluate(canvas => {
    const ctx = canvas.getContext('2d');
    return ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data[3];
  }), { timeout: 15_000 }).toBe(255);
  await preview.hover({ position: { x: 20, y: 30 } });
  await preview.click({ position: { x: 20, y: 30 } });
  await expect.poll(async () => {
    const saved = (await view()).space.nodes.find(node => node.id === pipeline.id);
    return JSON.parse(saved.content.payload).canvas.elements.find(node => node.id === parallax.id).component.x;
  }).not.toBe(0.4);
  console.log('Parallax renders pixels and the selected viewpoint persists.');
  const selected = button(node(sam.id), 'Select a point on the input image');
  await expect(selected).toBeVisible({ timeout: 40_000 });
  if (dog?.sample) {
    const input = node(sam.id).getByLabel('Object description');
    await input.fill('');
    await input.press('Enter');
    const bounds = await selected.boundingBox();
    await selected.click({ position: { x: dog.sample.x * bounds.width, y: dog.sample.y * bounds.height } });
  } else {
    await selected.click();
  }
  await expect(node(sam.id).locator('.pipeline-selection-dot')).toHaveCount(1);
  if (installedProfile) {
    await button(node(sam.id), 'Run').click();
    await expect(selectedForeground(sam.id)).toBeVisible({ timeout: 120_000 });
    const pointMask = await coverage(sam.id);
    assert(pointMask.opaque > 10 && pointMask.clear > 10, 'SAM point must select foreground');
    console.log('SAM 3 point selected a foreground object in the photograph.');
  }
  const out = await api('editorOpenCanvasImage', { projectId, targetId: pipeline.id, viewId: parallax.id, draft: graph, previewEdge: 160 });
  assert(out.src);
  await api('releaseImage', out.src);
  if (!installedProfile) {
    await expect(button(page, 'New node')).toBeVisible();
    await chromeCommand(page, 'New node', 'Auto Mask');
    await expect.poll(async () => {
      const saved = (await view()).space.nodes.find(node => node.id === pipeline.id);
      return JSON.parse(saved.content.payload).canvas.elements.filter(node => node.kind === 'autoMask').length;
    }).toBe(2);
    console.log('New node menu adds Auto Mask to the saved graph.');
  }
  console.log('Pipeline component qualification passed.');
} finally {
  await app.close();
}
