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
const run = await mkdtemp(path.join(parent, 'exposure-monitors-'));
const profile = path.join(run, 'Profile');
const gpu = process.argv.includes('--gpu');
const disabled = process.argv.includes('--cpu');
const gpuError = process.argv.includes('--gpu-error');
function linearSwatchesExr(values) {
  const join = (...buffers) => Buffer.concat(buffers.map(value => Buffer.isBuffer(value) ? value : Buffer.from(value)));
  const i32 = value => { const bytes = Buffer.alloc(4); bytes.writeInt32LE(value); return bytes; };
  const f32 = value => { const bytes = Buffer.alloc(4); bytes.writeFloatLE(value); return bytes; };
  const attr = (name, type, bytes) => join(name, [0], type, [0], i32(bytes.length), bytes);
  const box = join(i32(0), i32(0), i32(values.length - 1), i32(0));
  const channel = name => join(name, [0], i32(2), [0, 0, 0, 0], i32(1), i32(1));
  const header = join([0x76, 0x2f, 0x31, 0x01], i32(2),
    attr('channels', 'chlist', join(...['B', 'G', 'R'].map(channel), [0])),
    attr('compression', 'compression', [0]), attr('dataWindow', 'box2i', box), attr('displayWindow', 'box2i', box),
    attr('lineOrder', 'lineOrder', [0]), attr('pixelAspectRatio', 'float', f32(1)),
    attr('screenWindowCenter', 'v2f', join(f32(0), f32(0))), attr('screenWindowWidth', 'float', f32(1)), [0]);
  const samples = join(...values.map(f32));
  return join(header, i32(header.length + 8), i32(0), i32(0), i32(samples.length * 3), samples, samples, samples);
}
if (disabled) {
  await mkdir(profile);
  await writeFile(path.join(profile, 'hardware-acceleration.json'), '{"enabled":false}');
}
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
} });

try {
  const page = await app.firstWindow();
  if (gpuError) await page.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === 'webgpu' ? null : getContext.call(this, type, ...args);
    };
  });
  page.setDefaultTimeout(22_000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 1450, height: 1000 }));
  const choose = names => app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
  }, names);
  const api = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.ok(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => api('view', { renderEditorOutputs: false });
  const buttons = (scope, name) => scope.getByRole('button', { name, exact: true });
  const nodeBy = (space, type) => space.nodes.find(n => n.content.typeId === type);
  const nodeOn = (area, id) => area.locator('.react-flow__node[data-id=' + JSON.stringify(id) + ']');
  const monitor = (area, label) => area.getByRole('region', { name: label, exact: true });
  const monitors = [
    { title: 'False Color', type: 'forge.false-color', kind: 'falseColor' },
    { title: 'Stop Zone Map', type: 'forge.stop-zone', kind: 'stopZone' },
    { title: 'Zebra', type: 'forge.zebra', kind: 'zebra' },
  ];
  const falseColorLabels = ['Deep shadows', 'Shadows', 'Midtones', 'Brighter midtones', 'High signal', 'Very high signal'];
  const stopLabels = ['-6', '-5', '-4', '-3', '-2', '-1', '-0.5', '0', '+0.5', '+1', '+2', '+3', '+4', '+5', '+6', 'Black', 'Below', 'Above'];
  async function expectFullLegend(scope, labels) {
    const legend = scope.getByRole('group', { name: 'Exposure legend' });
    await expect(legend.locator('span')).toHaveText(labels);
    const fits = await legend.evaluate(element => {
      const legendBounds = element.getBoundingClientRect();
      return Array.from(element.querySelectorAll('span')).every(item => {
        const bounds = item.getBoundingClientRect();
        return bounds.top >= legendBounds.top - 1 && bounds.bottom <= legendBounds.bottom + 1 &&
          bounds.left >= legendBounds.left - 1 && bounds.right <= legendBounds.right + 1;
      });
    });
    assert.ok(fits, 'Every legend swatch and label should fit inside the preview');
  }
  const source = path.join(run, 'Exposure swatches.png');
  const png = await page.evaluate(() => {
    const image = document.createElement('canvas'); image.width = 480; image.height = 160;
    const ctx = image.getContext('2d'); ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, 240, 160);
    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, 60, 160);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(240, 0, 240, 160);
    ctx.fillStyle = '#b4f8c0'; ctx.fillRect(420, 0, 60, 160);
    return image.toDataURL().split(',')[1];
  });
  await writeFile(source, Buffer.from(png, 'base64'));
  const video = path.join(root, 'tests', 'fixtures', 'gallery-video', 'swatches-vp9.webm');

  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Exposure monitors qualification');
  await buttons(page, 'Create project').click();
  await choose([source, video]);
  await buttons(page, 'Import files').click();
  await expect.poll(async () => (await view()).space.nodes.length).toBe(2);
  for (const monitor of monitors) await chromeCommand(page, 'New node', monitor.title + ' Monitor');
  await chromeCommand(page, 'New node', 'Pipeline');
  const { space } = await view();
  const projectId = space.projectId;
  const photo = space.nodes.find(n => n.content.asset?.format === 'png');
  const clip = space.nodes.find(n => n.content.asset?.format === 'webm');
  const zebra = nodeBy(space, 'forge.zebra');
  const pipe = nodeBy(space, 'forge.pipeline');
  assert.ok(photo && clip && zebra && pipe);
  const spaceArea = page.getByLabel('Space canvas', { exact: true });
  const backToSpace = async () => {
    await buttons(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
    await expect(spaceArea).toBeVisible();
  };
  for (const { title, type } of monitors) {
    const item = nodeBy(space, type);
    assert.equal(item.label, title + ' Monitor');
    const card = nodeOn(spaceArea, item.id);
    const empty = title + ' monitor (no signal)';
    await expect(card.getByRole('img', { name: empty })).toBeVisible();
    await openSpaceNode(page, card);
    const blank = page.locator('.plain-content > .exposure-expanded').getByRole('img', { name: empty });
    await expect(blank).toBeVisible();
    assert.ok((await blank.boundingBox()).height > 100, 'The expanded empty screen uses the workspace');
    await backToSpace();
  }
  const apply = async change => api('apply', { projectId, operationId: randomUUID(), baseRevision: (await view()).revision, change });
  const link = (from, portId, to, input) => apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: from.id, portId }, target: { nodeId: to.id, portId: input } });
  for (const m of monitors) await link(photo, 'images', nodeBy(space, m.type), 'media');
  await link(photo, 'images', pipe, 'images');
  await link(clip, 'files', pipe, 'mediaA');

  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await expect(monitor(nodeOn(spaceArea, zebra.id), 'Zebra').getByRole('img', { name: 'Zebra overlay' })).toBeVisible();
  await expectFullLegend(monitor(nodeOn(spaceArea, nodeBy(space, 'forge.false-color').id), 'False Color'), falseColorLabels);
  await expectFullLegend(monitor(nodeOn(spaceArea, nodeBy(space, 'forge.stop-zone').id), 'Stop Zone Map'), stopLabels);
  for (const m of monitors) {
    await openSpaceNode(page, nodeOn(spaceArea, nodeBy(space, m.type).id));
    const openMonitor = page.locator('.plain-content > .exposure-expanded');
    const picture = openMonitor.getByRole('img', { name: m.title + ' overlay' });
    await expect(picture).toBeVisible();
    if (gpu || disabled || gpuError) await expect(picture).toHaveAttribute('data-render-backend', gpu ? 'gpu' : 'cpu');
    if (disabled || gpuError) await expect(picture).toHaveAttribute('data-render-reason', disabled ? 'acceleration-disabled' : 'webgpu-render-failed');
    await expect(openMonitor.getByRole('group', { name: 'Monitor controls' })).toBeVisible();
    await expect(openMonitor.locator('.exposure-sidebar')).toHaveCount(0);
    const fit = await picture.evaluate(canvas => {
      const image = canvas.getBoundingClientRect();
      const stage = canvas.closest('.exposure-stage').getBoundingClientRect();
      const plain = canvas.closest('.plain-content');
      return { aspect: image.width / image.height, width: image.width, fits: image.width <= stage.width + 1 &&
        image.height <= stage.height + 1, noScroll: plain.scrollHeight <= plain.clientHeight + 1 &&
        getComputedStyle(plain).scrollbarWidth === 'none' };
    });
    assert.ok(fit.fits && fit.noScroll && fit.width > 600, JSON.stringify(fit));
    assert.ok(Math.abs(fit.aspect - 3) < .02);
    if (m.kind === 'falseColor') {
      await expect(openMonitor).toContainText('Rec.709 / sRGB');
      await buttons(openMonitor, 'Statistics and export').click();
      await expect(openMonitor.getByText('High signal · [97, 99) IRE', { exact: false })).toBeVisible();
      await expect(openMonitor.getByText('Unmapped · 38,400 px · 50.0000%')).toBeVisible();
      await picture.click({ position: { x: 30, y: 30 } });
      await expect(openMonitor.getByLabel('Cursor values')).toContainText('Pinned · 0.00 IRE · Black');
      await buttons(openMonitor, 'Monitor settings').click();
      await openMonitor.getByLabel('Color profile').selectOption('redVideo');
      await buttons(openMonitor, 'Statistics and export').click();
      await expect(openMonitor.getByText('Red · [98.5, 100.5) IRE', { exact: false })).toBeVisible();
    } else if (m.kind === 'stopZone') {
      await expect(openMonitor.getByLabel('Cursor values')).toContainText('Pinned · 0.00 IRE · Black');
      await buttons(openMonitor, 'Statistics and export').click();
      await expect(openMonitor.getByText('Black · EV undefined · 9,600 px · 12.5000%')).toBeVisible();
      await expect(openMonitor.getByText('Measured finite min / mean / max (stops)')).toBeVisible();
      await expect(openMonitor.getByText('Palette floor / ceiling (stops)')).toBeVisible();
      await buttons(openMonitor, 'Monitor settings').click();
      const anchor = openMonitor.getByLabel('Anchor 1 (stops)', { exact: true });
      await anchor.fill('-7');
      await anchor.press('Enter');
      await buttons(openMonitor, 'Apply stop palette').click();
      await expect.poll(async () => JSON.parse(nodeBy((await view()).space, 'forge.stop-zone').content.payload).config?.stopPalette[0].value).toBe(-7);
    }
    if (m.kind !== 'zebra') await backToSpace();
  }
  const detail = page.locator('.plain-content > .exposure-expanded');
  await expect(detail).toBeVisible();
  await expect(detail.getByLabel('Cursor values')).toContainText('Pinned · 0.00 IRE · Black');
  await buttons(detail, 'Clear pinned pixel').click();
  await buttons(detail, 'Statistics and export').click();
  await expect(detail.getByText('Zebra 1 · 38,400 px · 50.0000%')).toBeVisible();
  await detail.getByText('Monitor settings', { exact: true }).click();
  const threshold = detail.getByRole('group', { name: 'Zebra 1', exact: true }).getByLabel('Threshold (IRE)');
  await expect(async () => {
    await detail.getByText('Monitor settings', { exact: true }).hover();
    await threshold.hover();
    await expect(page.getByRole('tooltip')).toContainText('Set the IRE value', { timeout: 2000 });
  }).toPass({ timeout: 8000 });
  await threshold.fill('49');
  await threshold.press('Enter');
  await detail.getByLabel('Zebra 1 channel').selectOption('any');
  await detail.getByLabel('Zebra 1 stripe direction').selectOption('horizontal');
  await expect.poll(async () => JSON.parse(nodeBy((await view()).space, 'forge.zebra').content.payload).config?.zebras[0].low).toBe(49);
  await expect(detail.locator('.exposure-sidebar')).toHaveCSS('scrollbar-width', 'none');
  await buttons(detail, 'Statistics and export').click();
  await expect(detail.getByRole('complementary', { name: 'Statistics and export' })).toContainText('67,200 px · 87.5000%');
  if (gpu || disabled || gpuError) await expect(detail.locator('.exposure-stats')).toHaveAttribute('data-statistics-backend', gpu ? 'gpu' : 'cpu');
  await expect(buttons(detail, 'Monitor settings')).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => {
    const save = URL.createObjectURL;
    URL.createObjectURL = function (blob) { window.lastExposureExport = blob; return save.call(URL, blob); };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download.endsWith('.fem') && !this.download.endsWith('-statistics.json')) click.call(this);
    };
  });
  await buttons(detail, 'Save measurement maps').click();
  await page.waitForFunction(() => window.lastExposureExport instanceof Blob);
  const data = await page.evaluate(async () => {
    const b = await window.lastExposureExport.arrayBuffer();
    const header = new DataView(b);
    const length = header.getUint32(4, true);
    return { magic: new TextDecoder().decode(new Uint8Array(b, 0, 4)), size: b.byteLength,
      payloadOffset: 8 + length, manifest: JSON.parse(new TextDecoder().decode(new Uint8Array(b, 8, length))) };
  });
  assert.equal(data.magic, 'FEM1');
  assert.equal(data.manifest.width, 480);
  assert.equal(data.manifest.source.projectId, projectId);
  assert.equal(data.manifest.profileVersion, 'forge-exposure-2');
  assert.equal(data.manifest.analysisSpace.signalTransfer, 'srgb');
  assert.deepEqual(data.manifest.analysisRegion, { left: 0, top: 0, right: 480, bottom: 160 });
  assert.equal(data.manifest.settings.zebras[0].channel, 'any');
  assert.equal(data.manifest.settings.zebras[0].orientation, 'horizontal');
  assert.equal(data.manifest.fields.at(-1).name, 'flags');
  assert.equal(data.size, data.payloadOffset + data.manifest.fields.reduce((n, f) => n + f.bytes, 0));
  await buttons(detail, 'Statistics and export').click();
  await buttons(detail, 'Analysis area').click();
  const box = await detail.getByRole('img', { name: 'Zebra overlay' }).boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width * .25, box.y + box.height * .25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .75, box.y + box.height * .75, { steps: 5 });
  await page.mouse.up();
  const readRegion = async () => JSON.parse(nodeBy((await view()).space, 'forge.zebra').content.payload).config?.region;
  await expect.poll(async () => Math.round((await readRegion())?.width * 100)).toBe(50);
  await buttons(detail, 'Full frame').click();
  await expect.poll(readRegion).toBeUndefined();
  await buttons(detail, 'Analysis area').click();
  await detail.getByRole('img', { name: 'Zebra overlay' }).click({ position: { x: 30, y: 30 } });
  await expect.poll(async () => Math.round((await readRegion())?.width * 480)).toBe(1);
  await buttons(detail, 'Statistics and export').click();
  await expect(detail.getByText('1 / 76,799', { exact: true })).toBeVisible();
  await expect(detail.getByText(/· 1 × 1$/)).toBeVisible();
  await page.evaluate(() => { window.lastExposureExport = undefined; });
  await buttons(detail, 'Save statistics').click();
  await page.waitForFunction(() => window.lastExposureExport instanceof Blob);
  const stats = await page.evaluate(async () => JSON.parse(await window.lastExposureExport.text()));
  assert.equal(stats.statistics.valid, 1);
  assert.equal(stats.statistics.omitted, 76_799);
  assert.equal(stats.analysisRegion.right - stats.analysisRegion.left, 1);
  assert.equal(stats.analysisRegion.bottom - stats.analysisRegion.top, 1);
  await page.evaluate(() => {
    window.testPngEncoder = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = callback => setTimeout(() => callback(null), 0);
  });
  try {
    await buttons(detail, 'Save overlay preview').click();
    await expect(detail.getByRole('alert')).toHaveText('Exposure export failed.');
    await expect.poll(async () => {
      const reply = await api('logsPage', { before: null, query: 'EXPOSURE_EXPORT_FAILED' });
      return reply.rows.map(row => [row.component, row.details?.monitorKind]);
    }).toEqual([['Image scopes', 'zebra']]);
  } finally {
    await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.testPngEncoder; });
  }
  await buttons(detail, 'Full frame').click();
  await page.screenshot({ path: path.join(run, 'exposure-workbench.png') });
  console.log('All three Space monitors keep the entire image visible. Zebra settings, region and exports passed. Evidence: ' + run);
  await backToSpace();
  await openSpaceNode(page, nodeOn(spaceArea, pipe.id));
  const canvas = page.getByRole('region', { name: 'Pipeline', exact: true });
  await expect(canvas).toBeVisible();
  for (const m of monitors) await chromeCommand(page, 'New node', m.title + ' Monitor');
  const saved = nodeBy((await view()).space, 'forge.pipeline');
  const graph = JSON.parse(saved.content.payload).canvas;
  const port = graph.elements.find(n => n.kind === 'import');
  for (const [index, m] of monitors.entries()) {
    const node = graph.elements.find(n => n.kind === m.kind);
    assert.ok(node, 'Pipeline menu did not save ' + m.kind);
    await expect(nodeOn(canvas, node.id).getByRole('img', { name: m.title + ' monitor (no signal)' })).toBeVisible();
    node.position = { x: 88 + 610 * index, y: 320 };
    graph.lines.push({ from: port.id, to: node.id, id: randomUUID(), route: 'orthogonal', text: '',
      sourcePort: m.kind === 'zebra' ? 'mediaA' : 'image' });
  }
  await apply({ kind: 'editEditorCanvas', id: pipe.id, document: graph });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await openSpaceNode(page, nodeOn(spaceArea, pipe.id));
  await buttons(canvas, 'Fit all').click();
  for (const m of monitors) {
    const node = graph.elements.find(n => n.kind === m.kind);
    const scope = monitor(nodeOn(canvas, node.id), m.title);
    const picture = scope.getByRole('img', { name: m.title + ' overlay' });
    await expect(picture).toBeVisible();
    if ((gpu || disabled || gpuError) && m.kind !== 'zebra') {
      await expect(picture).toHaveAttribute('data-render-backend', gpu ? 'gpu' : 'cpu');
    }
  }
  const videoNode = monitor(nodeOn(canvas, graph.elements.find(n => n.kind === 'zebra').id), 'Zebra');
  await buttons(videoNode, 'Video controls').click();
  const player = videoNode.locator('video');
  await expect(player).toBeAttached();
  await expect(videoNode.getByRole('slider', { name: 'Seek video' })).toBeVisible();
  await expect(videoNode.locator('.space-video-picture')).toHaveCSS('height', '1px');
  await expect.poll(() => player.evaluate(video => video.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  await player.evaluate(video => {
    video.currentTime = Math.min(.6, video.duration / 2);
  });
  await expect.poll(async () => {
    const time = (await videoNode.locator('.exposure-status').textContent()).match(/0:00\.(\d{3})/);
    return time ? Number(time[1]) : 0;
  }).toBeGreaterThan(150);
  await expect(videoNode.locator('.exposure-status')).toContainText('swatches-vp9.webm');
  const colors = monitor(nodeOn(canvas, graph.elements.find(n => n.kind === 'falseColor').id), 'False Color');
  await colors.getByText('Monitor settings', { exact: true }).click();
  await colors.getByLabel('Input samples').selectOption('native');
  await expect(colors.locator('.exposure-info')).toContainText('Declared native RGB');
  await expect(colors.getByRole('img', { name: 'False Color overlay' })).toHaveAttribute('data-render-backend', 'cpu');
  await expect(colors.getByRole('img', { name: 'False Color overlay' })).toHaveAttribute('data-render-reason', 'source-precision');
  const rendererErrors = await canvas.getByRole('status').allTextContents();
  assert.ok(rendererErrors.every(text => !text.includes('failed')));
  if (process.env.FORGE_EXPECT_MONITOR_LOGS === '1') {
    const operation = gpu ? 'exposureWebGpu' : disabled ? 'exposureCpuDisabled' : 'exposureCpuFallback';
    await expect.poll(async () => {
      const result = await api('logsPage', { before: null, level: gpuError ? 'warning' : 'info', query: '' });
      return result.rows.some(row => row.details?.operation === operation);
    }).toBe(true);
  }
  console.log('All three Pipeline monitors display, native RGB reads the original PNG, and video seeking updates Zebra.');

  await backToSpace();
  const hdr = path.join(run, 'Linear reference.exr');
  await writeFile(hdr, linearSwatchesExr([0, .09, .18, .36, 1.5]));
  await choose([hdr]);
  await buttons(page, 'Import files').click();
  await expect.poll(async () => (await view()).space.nodes.some(item => item.content.asset?.format === 'exr')).toBe(true);
  await chromeCommand(page, 'New node', 'Stop Zone Map Monitor');
  const hdrSpace = (await view()).space;
  const hdrStop = hdrSpace.nodes.find(n => n.content.typeId === 'forge.stop-zone' && n.id !== nodeBy(space, 'forge.stop-zone').id);
  const hdrFile = hdrSpace.nodes.find(n => n.content.asset?.format === 'exr');
  await link(hdrFile, 'images', hdrStop, 'media');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await openSpaceNode(page, nodeOn(spaceArea, hdrStop.id));
  const hdrOverlay = detail.getByRole('img', { name: 'Stop Zone Map overlay' });
  await expect(hdrOverlay).toHaveAttribute('data-render-reason', 'source-precision');
  const hdrBounds = await hdrOverlay.boundingBox();
  for (const [index, stops] of [[1, '−1.00'], [2, '0.00'], [3, '1.00']]) {
    await page.mouse.move(hdrBounds.x + hdrBounds.width * (index + .5) / 5, hdrBounds.y + hdrBounds.height / 2);
    await expect(detail.getByLabel('Cursor values')).toContainText(' ' + stops.replace('−', '-') + ' stops');
  }
  await buttons(detail, 'Statistics and export').click();
  await expect(detail.getByText(/Boundary saturation/)).toBeVisible();
  await expect(detail.getByText('Measured finite min / mean / max (stops)')).toBeVisible();
  await expect(detail.getByText(/-1\.00 \/ .* \/ 3\.06/)).toBeVisible();
  console.log('OpenEXR retained Float32 levels from −1 to +3.06 stops in the Windows monitor.');
} finally {
  await app.close();
}
