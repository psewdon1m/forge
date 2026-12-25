import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, isolateClipboard, openSpaceNode, operationNotice } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'space-visual-tools-'));
const html = path.join(run, 'example.htm');
await writeFile(html, `<!doctype html><button>Press here</button><output id="state">Starting</output>
  <!-- ${'x'.repeat(16 * 1024 * 1024)} -->
  <script>
    const state = document.querySelector('#state');
    try { parent.document.body; state.textContent = 'Parent accessible'; }
    catch { state.textContent = 'Sandbox running'; }
    document.querySelector('button').onclick = () => { state.textContent = 'Pressed'; };
    document.addEventListener('securitypolicyviolation', event => {
      if (event.violatedDirective === 'connect-src') document.body.dataset.network = 'blocked';
    });
    fetch('https://example.invalid/').catch(() => {});
  </script>`);
const app = await _electron.launch({ executablePath, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });

try {
  const page = await app.firstWindow();
  await isolateClipboard(app);
  await app.evaluate(({ clipboard, nativeImage }) => {
    clipboard.write = async items => {
      const blob = await items[0]?.getType('image/png');
      if (blob) {
        const bytes = Buffer.from(await blob.arrayBuffer());
        const image = nativeImage.createFromBuffer(bytes);
        globalThis.forgeWrittenClipboard = { size: image.getSize(), pixels: image.toBitmap().toString('base64') };
      }
    };
  });
  page.setDefaultTimeout(18_000);
  const png = path.join(run, 'red.png');
  await app.evaluate(({ BrowserWindow, dialog }, { run, html, png }) => {
    BrowserWindow.getAllWindows()[0].showInactive();
    dialog.showOpenDialog = async (_window, options) =>
      ({ canceled: false, filePaths: options.properties.includes('openFile') ? [html, png] : [run] });
  }, { run, html, png });
  const red = await app.evaluate(({ nativeImage }) => {
    const bgra = Buffer.from(Array.from({ length: 256 }, () => [0, 0, 255, 255]).flat());
    return nativeImage.createFromBitmap(bgra, { width: 16, height: 16 }).toPNG().toString('base64');
  });
  await writeFile(png, Buffer.from(red, 'base64'));
  const button = name => page.getByRole('button', { name, exact: true });
  const api = async (method, data) => {
    const reply = await page.evaluate(([method, data]) => window.forge.project[method](data), [method, data]);
    assert.ok(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => api('view', { renderEditorOutputs: false });
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');

  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Visual tools qualification');
  await button('Create project').click();
  await expect(page.getByLabel('Space canvas')).toBeVisible();
  await button('Import files').click();
  await expect.poll(async () => (await view()).space.nodes.filter(node => node.content.kind === 'asset').length).toBe(2);
  const imported = (await view()).space.nodes.find(node => node.content.asset?.name === 'example.htm');
  assert.equal(imported.content.asset.format, 'html');
  await button('Fit all').click();
  const frame = card(imported.id).frameLocator('iframe[title="example.htm · HTML preview"]');
  await expect(frame.getByText('Sandbox running')).toBeVisible();
  await expect(frame.locator('body')).toHaveAttribute('data-network', 'blocked');
  await frame.getByRole('button', { name: 'Press here' }).click();
  await expect(frame.getByText('Pressed')).toBeVisible();

  await chromeCommand(page, 'New node', 'Color');
  const swatch = (await view()).space.nodes.find(node => node.content.typeId === 'forge.color');
  await button('Fit all').click();
  await openSpaceNode(page, card(swatch.id));
  await button('Choose color · #808080').click();
  await page.getByLabel('HEX', { exact: true }).fill('#14D9A7');
  await button('OK').click();
  await expect(button('Choose color · #14D9A7')).toBeVisible();
  await button('Back').click();
  await expect(card(swatch.id).getByRole('img', { name: 'Color #14D9A7' })).toBeVisible();

  await chromeCommand(page, 'New node', 'Wavelength Monitor');
  const { revision, space } = await view();
  const scope = space.nodes.find(node => node.content.typeId === 'forge.wavelength');
  await expect.poll(async () => (await api('logsPage', { before: null, query: 'component:image scopes' })).rows
    .some(row => row.summary === 'Add Wavelength Monitor' && row.details?.nodeId === scope.id)).toBe(true);
  const photo = space.nodes.find(node => node.content.asset?.name === 'red.png');
  await button('Fit all').click();
  await card(photo.id).locator('.card-head').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy image', exact: true }).click();
  await expect(operationNotice(page, 'Copy image', 'success')).toBeVisible();
  const copied = await app.evaluate(() => globalThis.forgeWrittenClipboard);
  assert.deepEqual(copied.size, { width: 16, height: 16 });
  const originalPixels = await app.evaluate(({ nativeImage }, base64) =>
    nativeImage.createFromBuffer(Buffer.from(base64, 'base64')).toBitmap().toString('base64'), red);
  assert.equal(copied.pixels, originalPixels);
  const copyLogs = async () => (await api('logsPage', { before: null, query: 'Copy image to clipboard' })).rows;
  await expect.poll(copyLogs).toEqual(expect.arrayContaining([expect.objectContaining({
    component: 'Files', outcome: 'success', summary: 'Copy image to clipboard',
    details: expect.objectContaining({ nodeId: photo.id }),
  })]));
  await app.evaluate(({ clipboard }) => { clipboard.write = async () => { throw new Error('Fixture clipboard locked'); }; });
  await card(photo.id).locator('.card-head').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy image', exact: true }).click();
  await expect(operationNotice(page, 'Copy image', 'failed')).toBeVisible();
  await expect.poll(copyLogs).toEqual(expect.arrayContaining([expect.objectContaining({
    component: 'Files', outcome: 'error', details: expect.objectContaining({ nodeId: photo.id }),
    error: expect.objectContaining({ code: 'CLIPBOARD_UNAVAILABLE' }),
  })]));
  assert.doesNotMatch(JSON.stringify(await copyLogs()), /red\.png|Fixture clipboard locked/);
  await card(photo.id).locator('.card-head').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Copy node/ }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^FORGE-SPACE\/1/);

  await openSpaceNode(page, card(photo.id));
  const picture = page.locator('.file-viewer-photo');
  await expect(picture.locator('img')).toBeVisible();
  await picture.hover();
  await page.mouse.wheel(0, -560);
  await expect(picture).toHaveAttribute('data-zoomed', 'true');
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect(picture).toHaveAttribute('data-zoomed', 'false');
  await button('Back').click();
  const htmlError = await page.evaluate(selection => window.forge.project.htmlPreview(selection), {
    projectId: space.projectId, nodeId: photo.id, versionId: photo.content.asset.versionId,
  });
  assert.equal(htmlError.error?.code, 'INVALID_INPUT');
  await expect.poll(async () => (await api('logsPage', { before: null, query: 'Open HTML preview' })).rows
    .some(row => row.error?.code === 'INVALID_INPUT' && row.details?.nodeId === photo.id)).toBe(true);
  await api('apply', { projectId: space.projectId, operationId: randomUUID(), baseRevision: revision,
    change: { kind: 'connect', id: randomUUID(), source: { nodeId: photo.id, portId: 'file' }, target: { nodeId: scope.id, portId: 'media' } },
  });
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button('Fit all').click();
  await expect(card(scope.id).locator('.space-scope-status')).toHaveText('red.png');
  const preview = card(scope.id).getByLabel('Dominant wavelength distribution');
  const expectUnoutlinedSpectrum = (plot, insets) => expect.poll(() => plot.evaluate((canvas, { left, right, top, bottom }) => {
    const scaleX = canvas.width / canvas.clientWidth;
    const scaleY = canvas.height / canvas.clientHeight;
    const x = Math.ceil((left + 2) * scaleX);
    const y = Math.ceil(top * scaleY);
    const width = canvas.width - x - Math.ceil((right + 2) * scaleX);
    const height = Math.ceil((canvas.clientHeight - bottom + .5) * scaleY) - y;
    if (width <= 0 || height <= 0) return false;
    const pixels = canvas.getContext('2d').getImageData(x, y, width, height).data;
    let fills = 0;
    let highlights = 0;
    for (let pixel = 0; pixel < pixels.length; pixel += 4) {
      const [red, green, blue] = pixels.subarray(pixel, pixel + 3);
      if (Math.max(red, green, blue) - Math.min(red, green, blue) > 24) fills += 1;
      if (red > 110 && red === green && red === blue) highlights += 1;
    }
    return fills > 0 && highlights === 0;
  }, insets)).toBe(true);
  await expectUnoutlinedSpectrum(preview, { left: 26, right: 9, top: 10, bottom: 21 });
  await openSpaceNode(page, card(scope.id));
  const wavelength = page.locator('.space-scope-expanded').getByLabel('Dominant wavelength distribution');
  await expectUnoutlinedSpectrum(wavelength, { left: 58, right: 18, top: 22, bottom: 43 });
  await wavelength.hover();
  await expect(page.getByLabel('Wavelength cursor')).toContainText('nm');
  await expect(page.getByText('Preview · 256 / 256 pixels')).toBeVisible();
  await expect(page.getByText(/sRGB \/ D65 · CIE 1931 2° · 5 nm bands/)).toBeVisible();
  await button('Back').click();

  await button('New project').click();
  await expect(page.getByRole('button', { name: 'Close Untitled', exact: true })).toBeVisible();
  await button('File').click();
  await page.getByRole('menuitem', { name: 'Open Recent', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Visual tools qualification', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Close Untitled', exact: true })).toHaveCount(0);
  assert.equal((await view()).space.projectId, space.projectId);
  await expect(card(swatch.id).getByRole('img', { name: 'Color #14D9A7' })).toBeVisible();
  const dropped = path.join(run, 'dropped.png');
  const dropPng = await app.evaluate(({ nativeImage }) =>
    nativeImage.createFromBitmap(Buffer.from([200, 0, 0, 255]), { width: 1, height: 1 }).toPNG().toString('base64'));
  await writeFile(dropped, Buffer.from(dropPng, 'base64'));
  const canvas = page.getByLabel('Space canvas', { exact: true });
  const point = await canvas.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    for (const y of [.25, .4, .55, .7]) for (const x of [.15, .3, .45, .6, .75, .85]) {
      const clientX = Math.round(bounds.x + bounds.width * x);
      const clientY = Math.round(bounds.y + bounds.height * y);
      if (document.elementFromPoint(clientX, clientY)?.matches('.react-flow__pane')) return { x: clientX, y: clientY };
    }
  });
  assert.ok(point, 'The test needs a blank Space pane');
  await page.evaluate(() => {
    window.forgeTestDrag = [];
    for (const type of ['dragenter', 'dragover', 'drop']) window.addEventListener(type, e => {
      window.forgeTestDrag.push([e.type, e.isTrusted, [...e.dataTransfer.types], e.dataTransfer.files.length]);
    }, true);
  });
  const dropFile = point => app.evaluate(async ({ BrowserWindow }, { dropped, x, y }) => {
    const driver = BrowserWindow.getAllWindows()[0].webContents.debugger;
    driver.attach('1.3');
    try {
      const data = { items: [], files: [dropped], dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await driver.sendCommand('Input.dispatchDragEvent', { type, x, y, data });
    } finally { driver.detach(); }
  }, { dropped, ...point });
  await dropFile(point);
  try { await expect.poll(async () => (await view()).space.nodes.some(node => node.content.asset?.name === 'dropped.png')).toBe(true); }
  catch (error) {
    console.error('Observed drag:', await page.evaluate(() => window.forgeTestDrag));
    console.error('Import notice:', await page.locator('.operation-notice[data-action="Import"]').getAttribute('title').catch(() => 'absent'));
    console.error('Assets:', (await view()).space.nodes.flatMap(node => node.content.asset?.name ?? []));
    console.error('File log:', (await api('logsPage', { before: null, query: 'component:files' })).rows.slice(0, 4).map(row => [row.summary, row.error?.code, row.details?.operation]));
    throw error;
  }
  const toolbar = await button('File').boundingBox();
  assert.ok(toolbar);
  await dropFile({ x: toolbar.x + toolbar.width / 2, y: toolbar.y + toolbar.height / 2 });
  await expect(operationNotice(page, 'Import', 'failed')).toHaveAttribute('title', /Drop files on Space/);
  await expect.poll(async () => (await api('logsPage', { before: null, query: 'component:files' })).rows
    .some(row => row.error?.code === 'INVALID_INPUT' && row.details?.operation === 'importDrop')).toBe(true);
  const raw = process.env.FORGE_TEST_RAW;
  if (raw) {
    await app.evaluate(({ dialog }, rawPath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [rawPath] });
    }, raw);
    await button('Import files').click();
    const findRaw = async () => (await view()).space.nodes.find(node => node.content.asset?.name === path.basename(raw));
    await expect.poll(async () => (await findRaw())?.content.asset.format).toBe('raw');
    await button('Fit all').click();
    await openSpaceNode(page, card((await findRaw()).id));
    await expect(picture.locator('img')).toBeVisible();
    await expect.poll(() => picture.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(200);
    await picture.hover();
    await page.mouse.wheel(0, -530);
    await expect(picture).toHaveAttribute('data-zoomed', 'true');
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await expect(picture).toHaveAttribute('data-zoomed', 'false');
    await button('Back').click();
    console.log('Real camera RAW Fit all passed.');
  }
  console.log('Space HTML isolation at 16 MiB, valid and rejected file drags, image and node copy, photo Fit all, Color, Wavelength and Open Recent passed.');
} finally {
  await app.close();
}
