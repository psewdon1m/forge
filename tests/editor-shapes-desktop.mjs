import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'editor-shapes-'));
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
  const api = (method, input) => page.evaluate(async ([method, input]) => {
    const reply = await window.forge.project[method](input);
    if (!reply.ok) throw new Error(JSON.stringify(reply.error));
    return reply.value;
  }, [method, input]);
  const title = 'Editor Shapes qualification';
  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill(title);
  await button(page, 'Create project').click();
  await chromeCommand(page, 'Add object', 'Add Pipeline');
  const { space } = await api('view');
  const projectId = space.projectId;
  const editorId = space.nodes.find(item => item.content.typeId === 'forge.pipeline').id;
  const editor = page.getByLabel('Space canvas', { exact: true }).locator(`.react-flow__node[data-id="${editorId}"]`);
  const preview = editor.locator('.asset-card-preview');
  await openSpaceNode(page, editor);
  const canvas = page.getByLabel('Pipeline canvas', { exact: true });
  const card = name => canvas.getByRole('group', { name, exact: true });
  const shapes = ['Rectangle', 'Ellipse', 'Polygon'];
  for (const name of shapes) {
    await chromeCommand(page, 'New node', name);
    await expect(button(card(name), 'Resize ' + name)).toBeEnabled();
  }
  const view = await api('view');
  const document = JSON.parse(view.space.nodes.find(node => node.id === editorId).content.payload).canvas;
  const create = (kind, x, y, settings) => ({
    id: randomUUID(), kind, position: { x, y }, width: 274, height: 192, text: '', ...settings,
  });
  const frame = create('frame', 0, 565, { frame: { width: 80, height: 40 } });
  const background = create('background', 300, 565, { background: { mode: 'solid', color: [255, 0, 0, 255] } });
  const foreground = create('background', 590, 565, { background: { mode: 'solid', color: [0, 255, 0, 255] } });
  const merge = create('merge', 1135, 70, { height: 300,
    merge: { mode: 'normal', operator: 'over', additive: 0, alphaGain: 1, burnIn: 0, blend: 1 } });
  const viewer = create('view', 1430, 60);
  const positions = { rectangle: { x: 0, y: 0 }, ellipse: { x: 370, y: 0 }, polygon: { x: 740, y: 0 },
    import: { x: 945, y: 550 }, export: { x: 1430, y: 290 } };
  const line = (from, to, targetPort) => ({ id: randomUUID(), from, to, route: 'orthogonal', text: '', sourcePort: 'image', targetPort });
  const exportId = document.elements.find(node => node.kind === 'export').id;
  await button(page, 'Back').click();
  await api('apply', { projectId, operationId: randomUUID(), baseRevision: (await api('view')).revision,
    change: { kind: 'editEditorCanvas', id: editorId, document: {
      ...document, elements: [...document.elements.map(item => ({
        ...item, position: positions[item.shapeMask?.geometry.kind ?? item.kind],
      })), frame, background, foreground, merge, viewer],
      lines: [line(background.id, merge.id, 'background'), line(foreground.id, merge.id, 'foreground'),
        line(merge.id, viewer.id), line(viewer.id, exportId)],
    } } });
  await choose([path.join(run, title)]);
  await chromeCommand(page, 'File', 'Open Project…');
  await expect(button(page, 'Fit all')).toBeEnabled();
  await button(page, 'Fit all').click();
  await openSpaceNode(page, editor);
  await button(canvas, 'Fit all').click();
  const rendered = card('Viewer').locator(':is(.editor-view-body,.comparison-stage) img');
  await expect(rendered).toHaveClass('alpha-checker');
  const output = async () => (await api('view')).editorOutputs?.[editorId];
  const pixels = async () => {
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
      return [[0, 0], [17, 11], [40, 20], [12, 9]].map(([x, y]) =>
        Array.from(ctx.getImageData(x, y, 1, 1).data));
    }, src);
  };
  const target = card('Merge').locator('.react-flow__handle.target[data-handleid="mask"]');
  async function connect(name) {
    const node = card(name);
    await expect(node.getByText('Mask out', { exact: true })).toBeVisible();
    await expect(node.locator('.react-flow__handle.target')).toHaveCount(0);
    const a = await node.locator('.react-flow__handle.source').boundingBox();
    const b = await target.boundingBox();
    assert(a && b);
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(target).toHaveAttribute('data-connected', 'true');
    await expect(button(node, 'Resize ' + name)).toBeEnabled();
  }
  const red = [255, 0, 0, 255], green = [0, 255, 0, 255];
  await connect('Rectangle');
  await expect.poll(pixels).toEqual([red, green, green, red]);
  await connect('Ellipse');
  await expect.poll(pixels).toEqual([red, red, green, red]);
  await connect('Polygon');
  const polygon = card('Polygon');
  await button(polygon, 'Draw polygon').click();
  const stage = polygon.locator('.editor-mask-stage svg');
  const area = await stage.boundingBox();
  assert(area);
  for (const [x, y] of [[.1, .15], [.5, .15], [.1, .85]]) {
    await page.mouse.click(area.x + x * area.width, area.y + y * area.height);
  }
  await button(polygon, 'Finish polygon').click();
  await expect.poll(pixels).toEqual([red, green, red, green]);
  const invert = polygon.getByRole('checkbox', { name: 'Invert', exact: true });
  await invert.check();
  await expect.poll(pixels).toEqual([green, red, green, red]);
  await invert.click({ modifiers: ['Control'] });
  await expect.poll(pixels).toEqual([red, green, red, green]);
  const opacity = polygon.getByRole('spinbutton', { name: 'Opacity', exact: true });
  await opacity.fill('0.5');
  await opacity.press('Enter');
  await expect.poll(async () => (await pixels())[3]).toEqual([127, 128, 0, 255]);
  await button(page, 'Back').click();
  await expect.poll(() => preview.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual([80, 40]);
  await openSpaceNode(page, editor);
  await card('Frame').getByText('Frame', { exact: true }).click();
  await page.keyboard.press('Delete');
  await expect(card('Frame')).toHaveCount(0);
  await expect.poll(output).toBeUndefined();
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
console.log('Editor Shapes PASS:', run);
