import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { chromeCommand, expectNoticeDetail, isolateClipboard, openSpaceNode, zoomDocument } from './chrome-command.mjs';
import { onePagePdf, oneParagraphDocx, oneWorksheetXlsx } from './document-fixtures.mjs';

const workspace = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const qualification = path.join(workspace, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'live-editor-'));
const title = 'Live Editor';
const folder = path.join(run, title);
const outside = path.join(run, 'External.md');
const softwarePreview = process.argv.includes('--software-preview');
if (softwarePreview) {
  await mkdir(path.join(run, 'Profile'), { recursive: true });
  await writeFile(path.join(run, 'Profile', 'hardware-acceleration.json'), '{"enabled":false}');
}
const app = await _electron.launch({ executablePath: electron, args: [workspace], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
try {
  await isolateClipboard(app);
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(window => { window.showInactive(); window.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  page.setDefaultTimeout(18_000);
  const button = (owner, name) => owner.getByRole('button', { name, exact: true });
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const editor = page.getByRole('region', { name: 'Editor workbench' });
  async function call(method, args) {
    const deadline = performance.now() + 8_000;
    for (;;) {
      const reply = await page.evaluate(([method, args]) => window.forge.project[method](args), [method, args]);
      // Core rejects the request before submitting it when its queue is full.
      if (reply.error?.code !== 'CORE_BUSY' || performance.now() >= deadline) return reply;
      await delay(100);
    }
  }
  async function value(method, args) {
    const reply = await call(method, args);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  }
  const coreView = () => value('view', { renderEditorOutputs: false });
  async function apply(change) {
    const view = await coreView();
    return call('apply', { projectId: view.space.projectId, baseRevision: view.revision, operationId: randomUUID(), change });
  }
  const connect = (source, portId, target, targetPort) => apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: source, portId }, target: { nodeId: target, portId: targetPort } });
  const mustConnect = async (...args) => {
    let reply = await connect(...args);
    for (let attempt = 0; attempt < 3 && reply.error?.code === 'REVISION_CONFLICT'; attempt++) {
      reply = await connect(...args);
    }
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
  };
  function file(name) { return path.join(folder, name); }
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const refresh = async () => {
    await chromeCommand(page, 'File', 'Revert to Saved Project…');
    await button(page, 'Fit all').click();
  };
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: options.title === 'Choose where to create the project folder' ? [folder] : globalThis.editorFiles,
    });
  }, run);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(title);
  await button(page, 'Create project').click();
  await expect(button(page, 'Import files')).toBeEnabled();
  const [png, gradedPng] = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const context = canvas.getContext('2d');
    context.fillStyle = '#96a64a';
    context.fillRect(0, 0, 160, 120);
    const flat = canvas.toDataURL().split(',')[1];
    const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
    gradient.addColorStop(0, '#183555');
    gradient.addColorStop(.6, '#9caa59');
    gradient.addColorStop(1, '#d17947');
    context.fillStyle = gradient;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#d3e4b3';
    context.fillRect(63, 37, 28, 31);
    return [flat, canvas.toDataURL().split(',')[1]];
  });
  const documents = {
    'notes.txt': 'original text\n', 'notes.md': '# Original', 'data.json': '{"status":"original"}',
    'grid.csv': 'name,count\nFirst,3\n',
    'book.xlsx': oneWorksheetXlsx('First entry'),
    'sample.png': Buffer.from(png, 'base64'), 'second.png': Buffer.from(gradedPng, 'base64'), 'hidden.pdf': onePagePdf('PRIVATE CONTENT'),
    'letter.docx': oneParagraphDocx('Original letter'),
    'no.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>',
  };
  await Promise.all(Object.entries(documents).map(([name, data]) => writeFile(file(name), data)));
  await writeFile(outside, '# External\n' + '0123456789\n'.repeat(27_000));
  execFileSync(process.env.FORGE_MEDIA_FFMPEG, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=96x64:r=12:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=500:duration=4', '-c:v', 'libx264', '-c:a', 'aac', file('clip.mp4')]);
  execFileSync(process.env.FORGE_MEDIA_FFMPEG, ['-loglevel', 'error', '-i', file('clip.mp4'), '-map', '0:v', '-c', 'copy', file('silent.mp4')]);
  execFileSync(process.env.FORGE_MEDIA_FFMPEG, ['-loglevel', 'error', '-i', file('clip.mp4'), '-c', 'copy', file('clip.mkv')]);
  execFileSync(process.env.FORGE_MEDIA_FFMPEG, ['-loglevel', 'error', '-i', file('clip.mp4'), '-c', 'copy', file('clip.mov')]);
  execFileSync(process.env.FORGE_MEDIA_FFMPEG, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x505050:s=96x64:r=12:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=500:duration=4', '-c:v', 'libx264', '-c:a', 'aac', file('independent.mp4')]);
  execFileSync(process.env.FORGE_MEDIA_FFMPEG, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=12',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '29', file('render-signal.mp4')]);
  const imported = [...Object.keys(documents), 'clip.mp4', 'silent.mp4', 'clip.mkv', 'clip.mov', 'independent.mp4', 'render-signal.mp4'];
  await app.evaluate((_, files) => { globalThis.editorFiles = files; }, [...imported.map(file), outside]);
  await button(page, 'Import files').click();
  await expectNoticeDetail(page, 'Import', 'success', 'Imported ' + (imported.length + 1) + ' of ' + (imported.length + 1) + ' files');
  const view = await coreView();
  const projectId = view.space.projectId;
  const assets = new Map(view.space.nodes.filter(node => node.content.asset).map(node => [node.content.asset.name, node.id]));
  const currentAsset = async name => (await coreView()).space.nodes.find(node => node.id === assets.get(name)).content.asset;
  const add = async (type, label, x) => {
    const id = randomUUID();
    const reply = await apply({ kind: 'add', node: { id, label, position: { x, y: -220 }, content: {
      kind: 'portal', typeId: type, plainId: randomUUID(), schemaVersion: 1, payload: '{}',
    } } });
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return id;
  };
  const editorId = await add('forge.simple-editor', 'Editor', 20);
  const saverId = await add('forge.saver', 'Saver', 320);
  const pulse = await add('forge.signal-button', 'Signal Button', 620);
  assert.equal((await connect(assets.get('no.svg'), 'file', editorId, 'files')).error.code, 'LINK_INCOMPATIBLE');
  assert.equal((await connect(pulse, 'signal', editorId, 'trigger')).ok, false);
  await mustConnect(editorId, 'files', saverId, 'files');
  await mustConnect(pulse, 'signal', saverId, 'trigger');
  assert.equal((await apply({ kind: 'editWorkflow', id: saverId, config: { folder: 'root' } })).ok, true);

  const cardPreview = card(editorId).getByRole('group', { name: 'Editor file preview' });
  const cardVideo = cardPreview.locator('video');
  async function open(name, beforeOpen) {
    const sourceId = assets.get(name);
    if (!(await coreView()).space.links.some(link => link.source.nodeId === sourceId &&
        link.target.nodeId === editorId && link.target.portId === 'files')) {
      await mustConnect(sourceId, 'file', editorId, 'files');
    }
    await refresh();
    await beforeOpen?.();
    await openSpaceNode(page, card(editorId));
    await expect(editor).toBeVisible();
  }
  const leave = () => button(page, 'Back').click();
  async function save() {
    const result = await value('runWorkflow', { projectId, nodeId: pulse });
    assert.equal(result.failed, 0);
    assert.equal(result.success, 1);
  }
  const ready = () => expect(editor.getByText('Files ready')).toBeVisible({ timeout: 40_000 });
  async function previewPixel(locator, position = .5) {
    const box = await locator.boundingBox();
    const [x, y] = Array.isArray(position) ? position : [position, position];
    const area = { x: Math.floor(box.x + box.width * x), y: Math.floor(box.y + box.height * y), width: 1, height: 1 };
    return app.evaluate(async ({ BrowserWindow }, rect) => {
      const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(rect, { stayHidden: true, stayAwake: true });
      const [blue, green, red, alpha] = image.toBitmap();
      return [red, green, blue, alpha];
    }, area);
  }

  async function verifyManualControls() {
    const field = (name, unit = '%') => editor.getByRole('textbox', { name: `${name} value (${unit})`, exact: true });
    const slider = name => editor.getByRole('slider', { name, exact: true });
    async function enter(name, text, expected, unit) {
      const input = field(name, unit);
      await input.fill(text);
      await input.press('Enter');
      await expect(slider(name)).toHaveValue(expected);
    }

    await open('sample.png');
    const photo = editor.getByRole('img', { name: 'sample.png' });
    await expect(photo).toBeVisible();
    const initialSource = await photo.getAttribute('src');
    await expect(field('Exposure')).toHaveAttribute('data-help', /^Type a value and press Enter or leave the field to apply/);
    await enter('Exposure', '-40%', '-0.4');
    await ready();
    await expect(photo).toHaveAttribute('src', initialSource);
    await field('Exposure').fill('100');
    await field('Exposure').press('Escape');
    await field('Exposure').blur();
    await expect(slider('Exposure')).toHaveValue('-0.4');
    await expect(field('Exposure')).toHaveValue('-40');
    await slider('Exposure').fill('.16');
    await expect(field('Exposure')).toHaveValue('16');
    await enter('Exposure', 'invalid', '0.16');
    await field('Grain threshold').fill('34,6%');
    await field('Grain threshold').press('Tab');
    await expect(slider('Grain threshold')).toHaveValue('0.35');
    await enter('Grain size', '25×', '12', '×');
    await field('Grain size', '×').click({ modifiers: ['Control'] });
    await expect(slider('Grain size')).toHaveValue('1');
    await enter('Grain size', '4', '4', '×');
    await enter('Grain', '45', '0.45');
    await ready();
    await leave();

    const external = path.join(run, 'Выход Saver');
    await mkdir(external);
    await app.evaluate(({ dialog }, external) => {
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async (window, options) => options.title === 'Choose export folder'
        ? { canceled: false, filePaths: [external] } : original(window, options);
    }, external);
    const saver = card(saverId);
    const exportPath = saver.getByRole('textbox', { name: 'Export path', exact: true });
    const savedFolder = async () => JSON.parse((await coreView()).space.nodes.find(node => node.id === saverId).content.payload).config.folder;
    await expect(async () => {
      await exportPath.hover();
      await button(saver, 'Choose').hover();
      await expect(page.getByRole('tooltip')).toContainText('including a folder outside the project', { timeout: 1800 });
    }).toPass({ timeout: 7500 });
    await button(saver, 'Choose').click();
    await expect.poll(savedFolder).toBe(external);
    await expect(exportPath).toHaveValue(external);
    await save();
    const exported = await readFile(path.join(external, 'sample.png'));
    assert.notEqual(sha(exported), sha(documents['sample.png']));
    const nested = path.join(external, 'New', 'Nested');
    await exportPath.fill(nested);
    await exportPath.press('Enter');
    await expect.poll(savedFolder).toBe(nested);
    await save();
    const output = path.join(nested, 'sample.png');
    assert.deepEqual(await readFile(output), exported);
    await writeFile(output, 'Previous file');
    await save();
    assert.deepEqual(await readFile(output), exported);
    assert.deepEqual(await readFile(file('sample.png')), documents['sample.png']);
    await apply({ kind: 'editWorkflow', id: saverId, config: { folder: path.join(output, 'Blocked') } });
    const blocked = await value('runWorkflow', { projectId, nodeId: pulse });
    assert.equal(blocked.failed, 1);
    await expect.poll(async () => {
      const logs = await value('logsPage', { before: null, query: blocked.pulse });
      const event = logs.rows.find(row => row.details?.operation === 'forge.saver');
      assert(!JSON.stringify(event ?? {}).includes(path.basename(external)));
      return event?.error?.code;
    }).toBe('SAVER_DESTINATION_UNAVAILABLE');
    assert.deepEqual(await readFile(output), exported);

    await open('clip.mp4');
    const timeline = editor.getByRole('region', { name: 'Video timeline' });
    const ruler = timeline.getByLabel('Timeline ruler', { exact: true });
    await expect(slider('Volume')).toBeEnabled();
    // Loading metadata resets the playhead. Seek only after the preview is ready.
    await expect.poll(() => editor.locator('video').evaluate(video => video.readyState)).toBeGreaterThanOrEqual(1);
    const bounds = await ruler.boundingBox();
    await ruler.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
    await expect(timeline.getByLabel('Timeline timecode')).toContainText('00:00:02:00');
    await timeline.getByLabel('Timeline ruler and tracks').press('Control+b');
    const clips = timeline.locator('.editor-timeline-clip[data-lane="video"]');
    await expect(clips).toHaveCount(2);
    await clips.last().click();
    await enter('Tint', '25', '0.25');
    await enter('Volume', '150%', '1.5');
    const inspect = await value('liveEditorOpen', { projectId, nodeId: editorId, versionId: (await currentAsset('clip.mp4')).versionId });
    assert.equal(inspect.recipe.clips[0].adjustments?.tint ?? 0, 0);
    assert.equal(inspect.recipe.clips[1].adjustments.tint, .25);
    await leave();
    await apply({ kind: 'editWorkflow', id: saverId, config: { folder: 'root' } });
    console.log('PASS: manual photo and clip controls, and Saver picker, nested paths and overwrite outside the project.');
  }

  async function verifyStableMediaEffects() {
    const adjustments = [
      ['Exposure', '.55'], ['Contrast', '.30'], ['Saturation', '.42'], ['Temperature', '-.47'], ['Tint', '.38'],
      ['Highlights', '.30'], ['Shadows', '-.32'], ['Vignette darkness', '.75'], ['Sharpen', '1.05'], ['Grain', '.61'],
      ['Grain threshold', '.30'], ['Grain size', '4'],
    ];
    await open('sample.png');
    const photo = editor.getByRole('img', { name: 'sample.png' });
    const frame = editor.locator('.live-media-frame');
    await expect(photo).toBeVisible();
    const original = await photo.getAttribute('src');
    await expect.poll(() => previewPixel(frame, .24)).toEqual([150, 166, 74, 255]);
    const distortionGrid = editor.getByRole('checkbox', { name: 'Show distortion grid' });
    const gridPath = frame.getByRole('img', { name: 'Lens distortion grid' }).locator('path').first();
    await distortionGrid.check();
    await expect(gridPath).toBeVisible();
    const neutralGrid = await gridPath.getAttribute('d');
    const distortion = editor.getByRole('slider', { name: 'Distortion', exact: true });
    await distortion.fill('0.35');
    await expect(gridPath).not.toHaveAttribute('d', neutralGrid);
    await distortion.fill('0');
    await ready();
    await distortionGrid.uncheck();
    await expect(gridPath).toHaveCount(0);
    for (const [name, setting] of adjustments) {
      const slider = editor.getByRole('slider', { name, exact: true });
      await slider.dispatchEvent('pointerdown', { button: 0 });
      await slider.fill(setting);
      await expect(editor.locator('.live-media-processed:not([hidden])')).toHaveCount(1);
      // Wait for the compositor to paint the live effect while Files is still on the previous edit.
      await photo.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const before = await previewPixel(frame, .24);
      await slider.dispatchEvent('pointerup', { button: 0 });
      await ready();
      assert.equal(Number(await slider.inputValue()), Number(setting), name);
      await expect(photo).toHaveAttribute('src', original);
      await expect(editor.locator('.live-media-processed:not([hidden])')).toHaveCount(1);
      const after = await previewPixel(frame, .24);
      assert(Math.max(...before.map((channel, index) => Math.abs(channel - after[index]))) <= 2,
        `${name} preview changed after Files was published: ${before} → ${after}`);
    }
    for (const [name, color] of [['Highlights color', '#aa4665'], ['Shadows color', '#3c6d93']]) {
      const control = editor.getByLabel(name, { exact: true });
      await control.fill(color);
      await control.blur();
      await ready();
      await expect(control).toHaveValue(color);
      await expect(photo).toHaveAttribute('src', original);
      await expect(editor.locator('.live-media-processed:not([hidden])')).toHaveCount(1);
    }
    for (const name of ['Flip horizontally', 'Flip vertically']) {
      const flip = button(editor, name);
      await flip.click();
      await ready();
      await expect(flip).toHaveAttribute('aria-pressed', 'true');
      await expect(photo).toHaveAttribute('src', original);
    }
    await button(editor, 'Crop & rotate').click();
    const angle = editor.getByLabel('Rotation angle');
    await angle.fill('17');
    await angle.press('Enter');
    const edge = button(editor, 'Crop left');
    await edge.press('Shift+ArrowRight');
    await editor.locator('.live-media-view').press('Enter');
    await ready();
    await expect(photo).toHaveAttribute('src', original);
    await expect(editor.locator('.live-media-plane')).toHaveAttribute('style', /rotate\(17deg\)/);
    const result = await value('liveEditorOpen', { projectId, nodeId: editorId, versionId: (await currentAsset('sample.png')).versionId });
    assert(result.preview && result.preview !== original);
    const dimensions = await page.evaluate(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, result.preview);
    assert.notDeepEqual(dimensions, [160, 120], 'The published photo must include the crop and rotation');
    assert.equal(result.recipe.grainThreshold, .3);
    assert.equal(result.recipe.grainSize, 4);
    const coloredGrain = editor.getByRole('checkbox', { name: 'Colored grain' });
    await expect(coloredGrain).not.toBeChecked();
    await coloredGrain.check();
    await ready();
    assert.equal((await value('liveEditorOpen', { projectId, nodeId: editorId, versionId: (await currentAsset('sample.png')).versionId })).recipe.grainColored, true);
    await coloredGrain.press('Control+z');
    await expect(coloredGrain).not.toBeChecked();
    await ready();
    await leave();

    await open('render-signal.mp4');
    const video = editor.locator('video');
    const play = editor.getByRole('button', { name: /^(Play|Pause) preview$/ });
    await expect(play).toBeEnabled();
    const videoSource = await video.getAttribute('src');
    await play.click();
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(0);
    const observeTransport = () => video.evaluate(element => {
      element.dataset.transportEvents = '';
      for (const type of ['pause', 'seeking', 'emptied']) {
        element.addEventListener(type, () => { element.dataset.transportEvents += type + ' '; });
      }
      return element.currentTime;
    });
    const started = await observeTransport();
    for (const [name, setting] of adjustments) {
      const slider = editor.getByRole('slider', { name, exact: true });
      await slider.fill(setting);
      assert.equal(Number(await slider.inputValue()), Number(setting), name);
      await expect(play).toHaveAccessibleName('Pause preview');
      await expect(video).toHaveAttribute('src', videoSource);
    }
    await coloredGrain.check();
    await expect(editor.locator('canvas[data-preview]:not([hidden])')).toHaveCount(1);
    for (const [name, color] of [['Highlights color', '#aa4665'], ['Shadows color', '#3c6d93']]) {
      const control = editor.getByLabel(name, { exact: true });
      await control.fill(color);
      await control.blur();
      await expect(control).toHaveValue(color);
    }
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(started);
    await expect(editor.locator('canvas[data-preview]:not([hidden])')).toHaveCount(1);
    await expect(video).toHaveAttribute('data-transport-events', '');
    await play.click();
    await expect(play).toHaveAccessibleName('Play preview');
    await expect(video).toHaveAttribute('src', videoSource);
    await expect(button(editor, 'Last render')).toHaveCount(0);
    const videoDraft = await value('liveEditorOpen', { projectId, nodeId: editorId,
      versionId: (await currentAsset('render-signal.mp4')).versionId });
    assert.equal(videoDraft.recipe.clips[0].adjustments.grainThreshold, .3);
    assert.equal(videoDraft.recipe.clips[0].adjustments.grainSize, 4);
    assert.equal(videoDraft.recipe.clips[0].adjustments.grainColored, true);
    await leave();

    await open('clip.mp4');
    const volume = editor.getByRole('slider', { name: 'Volume', exact: true });
    await expect(volume).toBeEnabled();
    await play.click();
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(.15);
    const audioStart = await observeTransport();
    await volume.fill('.60');
    await expect(volume).toHaveValue('0.6');
    await expect(play).toHaveAccessibleName('Pause preview');
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(audioStart);
    await expect(video).toHaveAttribute('data-transport-events', '');
    await play.click();
    await leave();
    console.log('PASS: photo preview stays stable through publishing and video effects preserve playback.');
  }

  async function verifyPdfEditing() {
    const cardPhoto = cardPreview.locator('img');
    let initialPdf;
    await open('hidden.pdf', async () => {
      await expect(cardPhoto).toBeVisible();
      initialPdf = await cardPhoto.getAttribute('src');
    });
    await expect(editor.getByText('1 / 1')).toBeVisible();
    const pdfPage = editor.getByLabel('PDF page', { exact: true });
    await expect(pdfPage.locator('canvas').first()).toHaveAttribute('width', '900');
    await expect(page.locator('.statusbar')).toHaveCount(0);
    await expect(editor.getByRole('group', { name: 'Page navigation' })).toBeInViewport();
    const pdfZoom = editor.getByRole('group', { name: 'PDF zoom', exact: true });
    const zoomLevel = pdfZoom.getByLabel('PDF zoom level');
    await expect(zoomLevel).toHaveText('100%');
    const { width: initialWidth } = await pdfPage.boundingBox();
    const pdfViewport = editor.locator('.live-pdf-scroll');
    await zoomDocument(page, pdfViewport, -120);
    await expect.poll(async () => (await pdfPage.boundingBox()).width).toBeGreaterThan(initialWidth * 1.2);
    await pdfViewport.focus();
    await expect(pdfViewport).toHaveCSS('outline-style', 'none');
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await expect(zoomLevel).toHaveText('100%');
    const clickPdf = async (x, y) => {
      const { width, height } = await pdfPage.boundingBox();
      await pdfPage.click({ position: { x: width * x, y: height * y } });
    };
    await button(editor, 'Add text').click();
    await expect(editor.getByRole('navigation', { name: 'PDF tools' }).getByRole('textbox')).toHaveCount(0);
    const inline = pdfPage.getByRole('textbox', { name: 'PDF page text' });
    await clickPdf(.1, .7);
    await expect(inline).toBeFocused();
    await inline.fill('Added text\nSecond line');
    await inline.press('End');
    await inline.press('Space');
    await inline.press('Space');
    await expect(inline).toHaveValue('Added text\nSecond line  ');
    await inline.fill('Added text\nSecond line');
    await inline.press('Control+Enter');
    await expect(inline).toHaveCount(0);
    await ready();
    await button(pdfZoom, 'Zoom in').click();
    await expect(zoomLevel).toHaveText('125%');
    await expect(pdfPage.locator('canvas').first()).toHaveAttribute('width', '1125');
    await expect.poll(async () => (await pdfPage.boundingBox()).width / initialWidth).toBeCloseTo(1.25, 2);
    await clickPdf(.11, .71);
    await expect(inline).toHaveValue('Added text\nSecond line');
    await inline.fill('Discarded');
    await inline.press('Escape');
    await expect(inline).toHaveCount(0);
    await clickPdf(.11, .71);
    await expect(inline).toHaveValue('Added text\nSecond line');
    await inline.fill('Revised text');
    await button(pdfZoom, 'Zoom out').click();
    await expect(inline).toHaveCount(0);
    await expect(zoomLevel).toHaveText('100%');
    await ready();
    await clickPdf(.11, .71);
    await expect(inline).toHaveValue('Revised text');
    await inline.press('Escape');
    await button(pdfZoom, 'Zoom in').click();
    await button(pdfZoom, 'Reset PDF zoom').click();
    await expect(zoomLevel).toHaveText('100%');
    await button(editor, 'Black box').click();
    const bounds = await pdfPage.boundingBox();
    await page.mouse.move(bounds.x + bounds.width * .06, bounds.y + bounds.height * .22);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * .75, bounds.y + bounds.height * .55);
    await page.mouse.up();
    await ready();
    await leave();
    await expect(cardPhoto).toBeVisible();
    await expect(cardPhoto).not.toHaveAttribute('src', initialPdf);
    await save();
    const savedPdf = await PDFDocument.load(await readFile(file('hidden.pdf')));
    assert.equal(savedPdf.getPageCount(), 1);
    assert.ok(savedPdf.getPage(0).node.Resources().get(PDFName.of('XObject')));
    assert.equal(savedPdf.getPage(0).node.Resources().get(PDFName.of('Font'))?.keys().length ?? 0, 0);
  }

  async function verifyEditingTools() {
    await open('notes.txt');
    assert.equal(await editor.getByRole('button', { name: 'Render output' }).count(), 0);
    const text = editor.getByRole('textbox', { name: 'File text' });
    await expect(text).toHaveValue(documents['notes.txt']);
    await text.click();
    await expect(text).toBeFocused();
    await expect(text).toHaveCSS('outline-style', 'none');
    await text.fill('Changed without a render button\n');
    await ready();
    assert.equal(await readFile(file('notes.txt'), 'utf8'), documents['notes.txt']);
    const oldText = await currentAsset('notes.txt');
    await leave();
    await expect(cardPreview).toContainText('Changed without a render button');
    await expect(cardPreview).toHaveCSS('pointer-events', 'none');
    await save();
    assert.equal(await readFile(file('notes.txt'), 'utf8'), 'Changed without a render button\n');
    await expect.poll(async () => (await currentAsset('notes.txt')).versionId, { timeout: 18_000 }).not.toBe(oldText.versionId);
    await openSpaceNode(page, card(editorId));
    await expect(text).toHaveValue('Changed without a render button\n');
    await leave();
    assert.equal((await apply({ kind: 'editWorkflow', id: saverId, config: { replace: 2 } })).ok, true);
    await open('External.md');
    await expect.poll(async () => (await text.inputValue()).length).toBeGreaterThan(256 * 1024);
    const originalExternal = await readFile(outside);
    await text.fill('# Updated external source');
    await leave();
    await writeFile(file('External.md'), '# Old exported copy');
    await save();
    assert.equal(await readFile(file('External.md'), 'utf8'), '# Updated external source');
    assert.deepEqual(await readFile(outside), originalExternal);

    await open('data.json');
    await text.fill('{"status":');
    await expect(editor.getByRole('alert')).toContainText('JSON syntax');
    await text.fill('{"status":"changed"}');
    await ready();
    await leave();
    await expect(cardPreview).toContainText('{"status":"changed"}');
    await save();
    assert.equal(JSON.parse(await readFile(file('data.json'), 'utf8')).status, 'changed');

    await open('sample.png');
    await expect(editor.locator('.live-editor-header')).toHaveCount(0);
    const picture = editor.getByRole('img', { name: 'sample.png' });
    const guides = editor.locator('.media-guides');
    for (const name of ['Rule of thirds', 'Center axes', 'Diagonals']) await button(editor, name).click();
    await expect(guides.locator('[data-guide]')).toHaveCount(3);
    for (const name of ['Rule of thirds', 'Center axes', 'Diagonals']) await button(editor, name).click();
    await expect(guides).toHaveCount(0);
    const source = await picture.getAttribute('src');
    const framing = button(editor, 'Crop & rotate');
    const frame = editor.locator('.live-media-frame');
    const cropFrame = editor.getByLabel('Crop frame', { exact: true });
    const resetEdits = button(editor, 'Reset edits');
    async function dragCropFrom(target, dx, dy, keys = [], pressAfterMove = false) {
      const bounds = await frame.boundingBox();
      const handle = await target.boundingBox();
      const x = handle.x + handle.width / 2;
      const y = handle.y + handle.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      if (!pressAfterMove) for (const key of keys) await page.keyboard.down(key);
      try {
        await page.mouse.move(x + bounds.width * dx, y + bounds.height * dy, { steps: 4 });
        if (pressAfterMove) for (const key of keys) await page.keyboard.down(key);
        const result = await cropFrame.boundingBox();
        return {
          x: (result.x - bounds.x) / bounds.width, y: (result.y - bounds.y) / bounds.height,
          width: result.width / bounds.width, height: result.height / bounds.height,
        };
      } finally {
        await page.mouse.up();
        for (const key of keys) await page.keyboard.up(key);
      }
    }
    const dragCrop = (name, dx, dy, keys, pressAfterMove) =>
      dragCropFrom(button(editor, 'Crop ' + name), dx, dy, keys, pressAfterMove);
    const checkCrop = (actual, expected) => {
      for (const [dimension, value] of Object.entries(expected)) expect(actual[dimension]).toBeCloseTo(value, 2);
    };
    await framing.click();
    const crop = editor.getByRole('button', { name: 'Crop left', exact: true });
    const box = await frame.boundingBox();
    const grip = await crop.boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 + box.width * .15, grip.y + grip.height / 2, { steps: 5 });
    await expect(editor.getByText('136 px', { exact: true })).toBeVisible();
    await expect(editor.locator('.live-editor-status')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(cropFrame).toHaveCount(0);
    await expect(framing).toHaveAttribute('aria-pressed', 'false');
    await ready();
    await page.mouse.up();
    const shownAspectRatio = () => frame.evaluate(element => element.clientWidth / element.clientHeight);
    await page.keyboard.press('Control+z');
    await expect.poll(shownAspectRatio).toBeCloseTo(160 / 120, 2);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(shownAspectRatio).toBeCloseTo(136 / 120, 2);
    await expect(picture).toHaveAttribute('src', source);
    await framing.click();
    await resetEdits.click();
    await button(editor, 'Crop top').press('Tab');
    const corner = button(editor, 'Crop top right');
    await expect(corner).toBeFocused();
    assert(await corner.evaluate(element => element.matches(':focus-visible')));
    await expect(corner).toHaveCSS('outline-style', 'none');
    checkCrop(await dragCrop('right', -.2, 0, ['Shift'], true), { x: 0, y: .1, width: .8, height: .8 });
    checkCrop(await dragCropFrom(cropFrame, .1, .05), { x: .1, y: .15, width: .8, height: .8 });
    checkCrop(await dragCropFrom(cropFrame, .3, .25), { x: .2, y: .2, width: .8, height: .8 });
    checkCrop(await dragCropFrom(cropFrame, -.5, -.5), { x: 0, y: 0, width: .8, height: .8 });
    await resetEdits.click();
    checkCrop(await dragCrop('left', .15, 0, ['Alt']), { x: .15, y: 0, width: .7, height: 1 });
    await resetEdits.click();
    checkCrop(await dragCrop('left', .15, 0, []), { x: .15, y: 0, width: .85, height: 1 });
    assert(await button(editor, 'Crop bottom right').evaluate(handle => {
      const box = handle.getBoundingClientRect();
      const crop = handle.parentElement.getBoundingClientRect();
      const line = getComputedStyle(handle, '::after');
      const { e, f } = new DOMMatrix(line.transform);
      const scale = box.width / handle.offsetWidth;
      const right = (box.x + box.width / 2) + (e + parseFloat(line.width)) * scale;
      const bottom = (box.y + box.height / 2) + (f + parseFloat(line.height)) * scale;
      return Math.abs(right - crop.right) < .5 && Math.abs(bottom - crop.bottom) < .5;
    }));
    const rotate = editor.getByRole('button', { name: 'Rotate image', exact: true });
    const rotationAngle = editor.getByRole('textbox', { name: 'Rotation angle', exact: true });
    const handle = await rotate.boundingBox();
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.keyboard.down('Shift');
    const sweep = Math.atan2(start.y - center.y, start.x - center.x);
    const radius = Math.hypot(start.y - center.y, start.x - center.x) * .7;
    await page.mouse.move(center.x + radius * Math.cos(sweep + Math.PI / 2),
      center.y + radius * Math.sin(sweep + Math.PI / 2), { steps: 6 });
    await expect(rotationAngle).toHaveValue('90.0');
    await page.keyboard.up('Shift');
    await page.mouse.up();
    await rotationAngle.click();
    await page.keyboard.type('-12,5');
    await rotationAngle.press('Enter');
    await expect(rotationAngle).toHaveValue('-12.5');
    await expect(cropFrame).toBeVisible();
    await expect(editor.locator('.live-media-plane')).toHaveAttribute('style', /rotate\(-12\.5deg\)/);
    await rotationAngle.fill('28.4');
    await rotationAngle.press('Escape');
    await expect(rotationAngle).toHaveValue('-12.5');
    await rotationAngle.fill('90');
    await rotationAngle.press('Tab');
    await expect(rotationAngle).toHaveValue('90.0');
    await editor.locator('.live-media-view').focus();
    await page.keyboard.press('Control+z');
    await expect(rotationAngle).toHaveValue('-12.5');
    await page.keyboard.press('Control+Shift+z');
    await expect(rotationAngle).toHaveValue('90.0');
    await framing.click();
    const viewport = editor.locator('.live-media-view');
    await viewport.hover();
    await page.mouse.wheel(0, -180);
    await expect(viewport).toHaveAttribute('data-zoomed', 'true');
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await expect(viewport).toHaveAttribute('data-zoomed', 'false');
    const exposure = editor.getByRole('slider', { name: 'Exposure', exact: true });
    const beforeExposure = await previewPixel(frame);
    const slider = await exposure.boundingBox();
    await page.mouse.move(slider.x + slider.width * .65, slider.y + slider.height / 2);
    await page.mouse.down();
    await expect.poll(async () => (await previewPixel(frame))[0]).toBeGreaterThan(beforeExposure[0] + 20);
    await expect(picture).toHaveAttribute('src', source);
    await expect(editor.locator('.live-media-processed:not([hidden])')).toHaveCount(1);
    await page.mouse.up();
    await exposure.click({ modifiers: ['Control'] });
    await expect(exposure).toHaveValue('0');
    const vignette = editor.getByRole('slider', { name: 'Vignette darkness', exact: true });
    const beforeVignette = await previewPixel(frame, .15);
    await vignette.fill('1');
    await expect.poll(async () => (await previewPixel(frame, .15))[0]).toBeLessThan(beforeVignette[0] - 12);
    await vignette.click({ modifiers: ['Control'] });
    await ready();
    await expect(editor.locator('canvas[data-preview]:not([hidden])')).toHaveCount(0);
    await expect.poll(async () => {
      const pixel = await previewPixel(frame);
      return Math.max(...[150, 166, 74, 255].map((channel, index) => Math.abs(channel - pixel[index])));
    }).toBeLessThanOrEqual(2);
    async function verifyWhiteBalance(label, position, changes) {
      const before = await previewPixel(frame);
      const control = editor.getByRole('slider', { name: label, exact: true });
      const bounds = await control.boundingBox();
      const y = bounds.y + bounds.height / 2;
      await page.mouse.move(bounds.x + bounds.width * position, y);
      await page.mouse.down();
      let live, value;
      try {
        value = await control.inputValue();
        assert(Math.abs(Number(value)) > .35, label + ' did not reach the intended slider position');
        await expect(picture).toHaveAttribute('src', source);
        await expect(editor.locator('.live-media-processed:not([hidden])')).toHaveCount(1);
        await expect.poll(async () => {
          live = await previewPixel(frame);
          return changes.every((direction, channel) => direction
            ? (live[channel] - before[channel]) * direction > 5 : Math.abs(live[channel] - before[channel]) <= 2);
        }).toBe(true);
      } finally { await page.mouse.up(); }
      await ready();
      await expect(control).toHaveValue(value);
      await expect(picture).toHaveAttribute('src', source);
      await expect(editor.locator('.live-media-processed:not([hidden])')).toHaveCount(1);
      await expect.poll(async () => {
        const rendered = await previewPixel(frame);
        return Math.max(...live.map((channel, index) => Math.abs(channel - rendered[index])));
      }, { message: label + ' differs between live preview and published photo' }).toBeLessThanOrEqual(2);
    }
    await verifyWhiteBalance('Temperature', .265, [-1, 0, 1]);
    await verifyWhiteBalance('Tint', .72, [1, -1, 1]);
    await editor.getByRole('slider', { name: 'Temperature', exact: true }).click({ modifiers: ['Control'] });
    await editor.getByRole('slider', { name: 'Tint', exact: true }).click({ modifiers: ['Control'] });
    await ready();
    await exposure.fill('.50');
    const shadowsColor = editor.getByLabel('Shadows color', { exact: true });
    await shadowsColor.fill('#5678aa');
    await shadowsColor.press('Control+z');
    await expect(shadowsColor).toHaveValue('#808080');
    await shadowsColor.press('Control+z');
    await expect(exposure).toHaveValue('0');
    await exposure.press('Control+Shift+z');
    await expect(exposure).toHaveValue('0.5');
    await exposure.press('Control+Shift+z');
    await expect(shadowsColor).toHaveValue('#5678aa');
    await ready();
    await expect(picture).toHaveAttribute('src', source);
    await expect(editor.locator('.live-media-processed:not([hidden])')).toHaveCount(1);
    const flip = button(editor, 'Flip horizontally');
    await flip.click();
    await expect(flip).toHaveAttribute('aria-pressed', 'true');
    await ready();
    await page.keyboard.press('Control+z');
    await expect(flip).toHaveAttribute('aria-pressed', 'false');
    await ready();
    assert.equal(sha(await readFile(file('sample.png'))), sha(documents['sample.png']));
    await leave();
    const cardPhoto = cardPreview.locator('img');
    await expect(cardPhoto).toBeVisible();
    await expect.poll(() => cardPhoto.evaluate(image => image.naturalWidth / image.naturalHeight)).toBeCloseTo(102 / 160, 2);
    const editedPreview = await cardPhoto.getAttribute('src');
    await app.evaluate(({ ipcMain }, sourceId) => {
      const channel = 'forge:project:viewer-asset';
      const original = ipcMain._invokeHandlers.get(channel);
      const gate = Promise.withResolvers();
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, input) => {
        if (input.nodeId === sourceId) await gate.promise;
        return original(event, input);
      });
      globalThis.releaseEditorPhotoSource = () => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, original);
        gate.resolve();
      };
    }, assets.get('sample.png'));
    try {
      await openSpaceNode(page, card(editorId));
      await expect(picture).toBeVisible();
      await expect(picture).toHaveAttribute('src', editedPreview);
      await expect(framing).toBeDisabled();
    } finally {
      await app.evaluate(() => globalThis.releaseEditorPhotoSource());
    }
    await expect(framing).toBeEnabled();
    await expect(flip).toBeEnabled();
    await expect(button(editor, 'Flip vertically')).toBeEnabled();
    await framing.click();
    await expect(cropFrame).toBeVisible();
    await expect(picture).not.toHaveAttribute('src', editedPreview);
    await expect.poll(() => picture.evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([160, 120]);
    await framing.click();
    await leave();
    await save();
    assert.notEqual(sha(await readFile(file('sample.png'))), sha(documents['sample.png']));
    const editedPng = await readFile(file('sample.png'));
    assert.equal(editedPng.readUInt32BE(16), 102);
    assert.equal(editedPng.readUInt32BE(20), 160);

    let originalVideo;
    await open('clip.mp4', async () => {
      await expect(cardVideo).toBeVisible();
      await expect.poll(() => cardVideo.evaluate(element => element.duration)).toBeCloseTo(4, 1);
      originalVideo = await cardVideo.getAttribute('src');
    });
    const timeline = editor.getByRole('region', { name: 'Video timeline' });
    const ruler = timeline.getByLabel('Timeline ruler', { exact: true });
    const tracks = timeline.getByLabel('Timeline ruler and tracks');
    const videoClips = timeline.locator('.editor-timeline-clip[data-lane="video"]');
    const audioClips = timeline.locator('.editor-timeline-clip[data-lane="audio"]');
    const v1 = timeline.getByRole('group', { name: 'Video track 1', exact: true });
    const v2 = timeline.getByRole('group', { name: 'Video track 2', exact: true });
    const v3 = timeline.getByRole('group', { name: 'Video track 3', exact: true });
    const a2 = timeline.getByRole('group', { name: 'Audio track 2', exact: true });
    const timecode = timeline.getByLabel('Timeline timecode');
    const frames = timeline.getByLabel('Timeline frame counter');
    async function renderVideo(show = false) {
      await button(editor, 'Render').click();
      await ready();
      await expect(button(editor, 'Edit clips')).toBeVisible();
      if (!show) await button(editor, 'Edit clips').click();
    }
    await expect(v1).toBeVisible();
    await expect(v2).toBeVisible();
    await expect(v3).toBeVisible();
    await expect(a2).toBeVisible();
    const timelineBounds = await timeline.boundingBox();
    assert(Math.abs(timelineBounds.x) < 2, 'Timeline should extend to the left edge');
    assert(Math.abs(timelineBounds.x + timelineBounds.width - await page.evaluate(() => innerWidth)) < 2,
      'Timeline should extend to the right edge');
    await expect(v2.locator('[data-clip]')).toHaveCount(0);
    await expect(videoClips).toHaveCount(1);
    await expect(timecode).toContainText('00:00:04:00');
    await expect(videoClips.first().locator('img').first()).toBeVisible({ timeout: 18_000 });
    await expect(audioClips.first().locator('svg use')).toHaveCount(1);
    await framing.click();
    checkCrop(await dragCrop('bottom right', -.125, -.125, ['Shift', 'Alt'], true),
      { x: .125, y: .125, width: .75, height: .75 });
    checkCrop(await dragCropFrom(cropFrame, .33, -.33), { x: .25, y: 0, width: .75, height: .75 });
    await resetEdits.click();
    await rotate.press('Shift+ArrowRight');
    await expect(rotationAngle).toHaveValue('15.0');
    await rotate.press('Enter');
    await expect(cropFrame).toHaveCount(0);
    const video = editor.locator('video');
    const clipSource = await video.getAttribute('src');
    await editor.getByRole('slider', { name: 'Temperature', exact: true }).fill('.50');
    await expect(editor.locator('canvas[data-preview]:not([hidden])')).toHaveCount(1);
    await expect(video).toHaveAttribute('src', clipSource);
    const viewportSize = await tracks.evaluate(element => element.clientWidth);
    const tracksBox = await tracks.boundingBox();
    const beforeWheel = [await timecode.textContent(), await frames.textContent(), await video.evaluate(element => element.currentTime)];
    async function wheelTimeline(key, delta) {
      await page.keyboard.down(key);
      try { await page.mouse.wheel(0, delta); }
      finally { await page.keyboard.up(key); }
    }
    await page.mouse.move(tracksBox.x + viewportSize * .7, tracksBox.y + 12);
    await wheelTimeline('Control', -320);
    await expect.poll(() => tracks.evaluate(element => element.scrollWidth)).toBeGreaterThan(viewportSize);
    await expect.poll(() => tracks.evaluate(element => element.scrollLeft)).toBeGreaterThan(20);
    const scrolled = await tracks.evaluate(element => element.scrollLeft);
    await wheelTimeline('Shift', -120);
    await expect.poll(() => tracks.evaluate(element => element.scrollLeft)).toBeLessThan(scrolled - 50);
    const audioLane = timeline.getByRole('group', { name: 'Audio track 1', exact: true });
    const audioLaneBox = await audioLane.boundingBox();
    await page.mouse.move(tracksBox.x + viewportSize * .5, audioLaneBox.y + audioLaneBox.height / 2);
    const beforeAudioScroll = await tracks.evaluate(element => element.scrollLeft);
    await wheelTimeline('Shift', 120);
    await expect.poll(() => tracks.evaluate(element => element.scrollLeft)).toBeGreaterThan(beforeAudioScroll + 50);
    const zoomedWidth = await tracks.evaluate(element => element.scrollWidth);
    await wheelTimeline('Control', 130);
    await expect.poll(() => tracks.evaluate(element => element.scrollWidth)).toBeLessThan(zoomedWidth);
    await tracks.press('Shift+Z');
    await expect.poll(() => tracks.evaluate(element => element.scrollLeft)).toBe(0);
    await page.mouse.move(tracksBox.x + viewportSize * .5, tracksBox.y + 12);
    await wheelTimeline('Control', 250);
    await expect.poll(async () => (await videoClips.first().boundingBox()).width).toBeLessThan(viewportSize * .75);
    await expect(timecode).toContainText('/ 00:00:04:00');
    await tracks.press('Shift+Z');
    assert.deepEqual([await timecode.textContent(), await frames.textContent(), await video.evaluate(element => element.currentTime)], beforeWheel);

    const rulerBox = await ruler.boundingBox();
    await ruler.click({ position: { x: rulerBox.width * .25, y: 12 } });
    await tracks.press('ArrowRight');
    await expect(timecode).toContainText('00:00:01:01');
    await expect(frames).toHaveText('Frame 14 / 48');
    await tracks.press('ArrowLeft');
    await expect(timecode).toContainText('00:00:01:00');
    const uncut = await v1.locator('[data-clip="0"]').boundingBox();
    await page.mouse.move(uncut.x + uncut.width * .25, uncut.y + uncut.height / 2);
    await page.mouse.down();
    await page.mouse.move(uncut.x + uncut.width * .5, uncut.y + uncut.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(timecode).toContainText('00:00:01:00 / 00:00:05:00');
    assert.equal(await v1.locator('[data-clip="0"]').evaluate(clip => clip.style.left), '20%');
    assert.equal(await audioClips.first().evaluate(clip => clip.style.left), '20%');
    const movedRuler = await ruler.boundingBox();
    await ruler.click({ position: { x: movedRuler.width / 10, y: 12 } });
    await expect(editor.locator('.live-media-gap')).toBeVisible();
    await button(timeline, 'Play preview').click();
    await expect(editor.locator('.live-media-gap')).toHaveCount(0);
    await button(timeline, 'Pause preview').press('Space');
    const timelinePlay = button(timeline, 'Play preview');
    await expect(timelinePlay).toBeFocused();
    await expect(timelinePlay).toHaveCSS('outline-style', 'none');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(timelinePlay).toBeFocused();
    await expect(timelinePlay).toHaveCSS('outline-style', 'solid');
    const movedSelection = { projectId, nodeId: editorId, versionId: (await currentAsset('clip.mp4')).versionId };
    const stagedMove = await value('liveEditorOpen', movedSelection);
    assert(Math.abs(stagedMove.recipe.clips[0].at - 1) < 1e-6);
    assert.equal(stagedMove.preview, undefined, 'A timeline edit should not render the video');
    await renderVideo(true);
    const firstRenderedPreview = (await value('liveEditorOpen', movedSelection)).preview;
    assert(firstRenderedPreview);
    await expect.poll(() => video.evaluate(element => element.duration)).toBeCloseTo(5, 1);
    await button(editor, 'Edit clips').click();
    const shifted = await v1.locator('[data-clip="0"]').boundingBox();
    await page.mouse.move(shifted.x + shifted.width / 2, shifted.y + shifted.height / 2);
    await page.mouse.down();
    await page.mouse.move(shifted.x + shifted.width / 4, shifted.y + shifted.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(timecode).toContainText('/ 00:00:04:00');
    await expect(v1.locator('[data-clip="0"]')).toHaveCSS('left', '0px');
    await expect(button(editor, 'Last render')).toBeEnabled();
    assert.equal((await value('liveEditorOpen', movedSelection)).preview, firstRenderedPreview);
    await button(timeline, 'Undo timeline edit').click();
    await expect(timecode).toContainText('/ 00:00:05:00');
    await button(timeline, 'Undo timeline edit').click();
    await expect(timecode).toContainText('/ 00:00:04:00');
    await expect(v1.locator('[data-clip="0"]')).toBeVisible();
    await tracks.press('n');
    await expect(button(timeline, 'Snapping (N)')).toHaveAttribute('aria-pressed', 'false');
    await tracks.press('n');
    await expect(button(timeline, 'Snapping (N)')).toHaveAttribute('aria-pressed', 'true');

    await button(timeline, 'Blade (B)').click();
    const lane = v1;
    const laneBox = await lane.boundingBox();
    for (const position of [.25, .375, .625, .75]) {
      await lane.click({ position: { x: laneBox.width * position, y: 28 } });
    }
    await expect(videoClips).toHaveCount(5);
    await expect(audioClips).toHaveCount(5);
    await button(timeline, 'Select (A)').click();
    const covering = await v1.locator('[data-clip="1"]').boundingBox();
    await page.mouse.move(covering.x + covering.width / 2, covering.y + covering.height / 2);
    await page.mouse.down();
    await page.mouse.move(covering.x + covering.width / 2 + laneBox.width * .375, covering.y + covering.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(videoClips).toHaveCount(4);
    await expect(timecode).toContainText('/ 00:00:04:00');
    await button(timeline, 'Undo timeline edit').click();
    await expect(videoClips).toHaveCount(5);
    const originalPosition = await v1.locator('[data-clip="1"]').evaluate(element => [element.style.left, element.style.width]);
    const moving = await v1.locator('[data-clip="1"]').boundingBox();
    const upper = await v2.boundingBox();
    await page.mouse.move(moving.x + moving.width / 2, moving.y + moving.height / 2);
    await page.mouse.down();
    await page.mouse.move(moving.x + moving.width / 2, upper.y + upper.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(v2.locator('[data-clip="1"]')).toBeVisible();
    assert.deepEqual(await v2.locator('[data-clip="1"]').evaluate(element => [element.style.left, element.style.width]), originalPosition);
    assert.deepEqual(await audioClips.nth(1).evaluate(element => [element.style.left, element.style.width]), originalPosition);
    await button(timeline, 'Undo timeline edit').click();
    await expect(v1.locator('[data-clip="1"]')).toBeVisible();
    await button(timeline, 'Redo timeline edit').click();
    await expect(v2.locator('[data-clip="1"]')).toBeVisible();
    await v2.locator('[data-clip="1"]').click();
    await button(timeline, 'Move selected clip to Video 3').click();
    await expect(v3.locator('[data-clip="1"]')).toBeVisible();
    await button(timeline, 'Move selected clip to Video 1').click();
    await expect(v1.locator('[data-clip="1"]')).toBeVisible();
    await videoClips.nth(1).click();
    await expect(audioClips.nth(1)).toHaveAttribute('data-selected', 'true');
    await tracks.press('Delete');
    await expect(videoClips).toHaveCount(4);
    await videoClips.nth(2).click();
    await button(timeline, 'Remove selection (Delete)').click();
    await expect(videoClips).toHaveCount(3);
    await expect(timecode).toContainText('/ 00:00:03:00');

    await button(timeline, 'Linked selection').click();
    await audioClips.nth(1).click();
    await expect(audioClips.nth(1)).toHaveAttribute('data-selected', 'true');
    await expect(videoClips.nth(1)).toHaveAttribute('data-selected', 'false');
    const fixedVideo = await videoClips.nth(1).evaluate(clip => clip.style.left);
    const movingAudio = await audioClips.nth(1).boundingBox();
    const secondAudioLane = await a2.boundingBox();
    await page.mouse.move(movingAudio.x + movingAudio.width / 2, movingAudio.y + movingAudio.height / 2);
    await page.mouse.down();
    await page.mouse.move(movingAudio.x + movingAudio.width / 2 + laneBox.width / 12,
      secondAudioLane.y + secondAudioLane.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(a2.locator('.editor-timeline-clip')).toHaveCount(1);
    assert.equal(await videoClips.nth(1).evaluate(clip => clip.style.left), fixedVideo);
    assert.notEqual(await a2.locator('.editor-timeline-clip').evaluate(clip => clip.style.left), fixedVideo);
    await button(timeline, 'Undo timeline edit').click();
    await expect(a2.locator('.editor-timeline-clip')).toHaveCount(0);
    await audioClips.nth(1).click();
    await tracks.press('Delete');
    await expect(audioClips).toHaveCount(2);
    await expect(videoClips).toHaveCount(3);
    await button(timeline, 'Undo timeline edit').click();
    await expect(audioClips).toHaveCount(3);
    await button(timeline, 'Redo timeline edit').click();
    await expect(audioClips).toHaveCount(2);
    await button(timeline, 'Linked selection').click();

    await button(timeline, 'Trim (T)').click();
    const tail = await videoClips.last().locator('[data-edge="end"]').boundingBox();
    await page.mouse.move(tail.x + tail.width / 2, tail.y + tail.height / 2);
    await page.mouse.down();
    await page.mouse.move(tail.x + tail.width / 2 - laneBox.width / 12, tail.y + tail.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(timecode).toContainText('/ 00:00:02:09');
    await ruler.click({ position: { x: rulerBox.width / 2.75, y: 10 } });
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeCloseTo(1.5, 2);
    if (process.env.FORGE_EDITOR_CAPTURE === '1') {
      const png = await app.evaluate(async ({ BrowserWindow }) => {
        const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
        return image.toPNG().toString('base64');
      });
      await writeFile(path.join(run, 'video-timeline.png'), Buffer.from(png, 'base64'));
    }
    await videoClips.first().click();
    await editor.getByRole('slider', { name: 'Volume' }).fill('.50');
    await renderVideo();
    const editSelection = { projectId, nodeId: editorId, versionId: (await currentAsset('clip.mp4')).versionId };
    const previewBeforeTrack = (await value('liveEditorOpen', editSelection)).preview;
    await button(timeline, 'Select (A)').click();
    await v1.locator('[data-clip="1"]').click();
    await button(timeline, 'Move selected clip to Video 2').click();
    await expect(v2.locator('[data-clip="1"]')).toBeVisible();
    const tracked = await value('liveEditorOpen', editSelection);
    assert.equal(tracked.recipe.clips[1].track, 2);
    assert.equal(tracked.preview, previewBeforeTrack, 'A track move with identical media output should reuse the preview');
    await leave();
    await expect(cardVideo).not.toHaveAttribute('src', originalVideo);
    await expect.poll(() => cardVideo.evaluate(element => element.duration)).toBeCloseTo(2.75, 1);
    await expect.poll(() => cardVideo.evaluate(element => element.currentTime)).toBeGreaterThan(0);
    assert.deepEqual(await cardVideo.evaluate(element => [element.controls, element.muted, element.loop, element.tabIndex]),
      [false, true, true, -1]);
    await expect(cardPreview.getByRole('button')).toHaveCount(0);
    await save();
    const duration = Number(execFileSync(process.env.FORGE_METADATA_FFPROBE,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file('clip.mp4')], { encoding: 'utf8' }).trim());
    assert(Math.abs(duration - 2.75) < .15, 'Unexpected timeline duration: ' + duration);
    const geometry = execFileSync(process.env.FORGE_METADATA_FFPROBE,
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file('clip.mp4')],
      { encoding: 'utf8' }).trim();
    assert.equal(geometry, '110,88');
    const extract = start => execFileSync(process.env.FORGE_MEDIA_FFMPEG,
      ['-v', 'error', '-ss', String(start), '-i', file('clip.mp4'), '-map', '0:a:0', '-t', '0.18', '-f', 's16le', '-']);
    assert(extract(.3).some(value => value !== 0), 'Sound should survive in the first segment');
    assert(extract(1.25).every(value => value === 0), 'Deleted audio should leave silence in the middle segment');
    await open('clip.mp4');
    await expect(audioClips).toHaveCount(1);
    await button(timeline, 'Clear audio track 1').click();
    await expect(audioClips).toHaveCount(0);
    await expect(videoClips).toHaveCount(1);
    await leave();
    await save();
    assert.equal(execFileSync(process.env.FORGE_METADATA_FFPROBE,
      ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file('clip.mp4')],
      { encoding: 'utf8' }).trim(), '', 'Saver must render the latest draft with the audio stream removed');
    for (const name of ['clip.mkv', 'clip.mov']) {
      const before = sha(await readFile(file(name)));
      await open(name);
      await editor.getByRole('slider', { name: 'Volume' }).fill('.45');
      await renderVideo();
      await leave();
      await expect(cardVideo).toBeVisible();
      await expect.poll(() => cardVideo.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(2);
      await save();
      assert.notEqual(sha(await readFile(file(name))), before, 'Previewing ' + name + ' must preserve the file for Saver');
    }
    await open('silent.mp4');
    await expect(videoClips).toHaveCount(1);
    await expect(timeline.locator('.editor-timeline-lane[data-lane="audio"]')).toHaveCount(2);
    await expect(audioClips).toHaveCount(0);
    await expect(editor.getByRole('slider', { name: 'Volume' })).toHaveCount(0);
    await leave();

    await open('independent.mp4');
    const clipLabel = editor.getByLabel('Clip receiving adjustments');
    const scopedExposure = editor.getByRole('slider', { name: 'Exposure', exact: true });
    const scopedVolume = editor.getByRole('slider', { name: 'Volume', exact: true });
    const scopedVideo = editor.locator('video');
    await expect(clipLabel).toHaveText('Clip 01');
    await scopedExposure.fill('.25');
    await scopedVolume.fill('.35');
    await framing.click();
    await dragCrop('left', .25, 0, []);
    await page.keyboard.press('Enter');
    await renderVideo();
    const scopedEdit = { projectId, nodeId: editorId, versionId: (await currentAsset('independent.mp4')).versionId };
    const whole = await value('liveEditorOpen', scopedEdit);
    assert.equal(whole.recipe.clips[0].adjustments.left, .25);
    const scopedRuler = await ruler.boundingBox();
    await ruler.click({ position: { x: scopedRuler.width / 2, y: 12 } });
    await tracks.press('Control+b');
    await expect(videoClips).toHaveCount(2);
    await expect(clipLabel).toHaveText('Clip 02');
    const inherited = await value('liveEditorOpen', scopedEdit);
    assert.deepEqual(inherited.recipe.clips.map(clip => clip.adjustments),
      [whole.recipe.clips[0].adjustments, whole.recipe.clips[0].adjustments]);
    assert.equal(inherited.preview, whole.preview, 'An unchanged split should reuse its rendered preview');
    await framing.click();
    await rotationAngle.fill('-18.6');
    await rotationAngle.press('Enter');
    await expect(cropFrame).toBeVisible();
    await expect(editor.locator('.live-media-plane')).toHaveAttribute('style', /rotate\(-18\.6deg\)/);
    const rotatedClips = (await value('liveEditorOpen', scopedEdit)).recipe.clips;
    assert.equal(rotatedClips[0].adjustments.rotation ?? 0, 0);
    assert.equal(rotatedClips[1].adjustments.rotation, -18.6);
    await page.keyboard.press('Enter');
    await expect(cropFrame).toHaveCount(0);
    await resetEdits.click();
    await expect(scopedExposure).toHaveValue('0');
    await expect(scopedVolume).toHaveValue('1');
    await expect(videoClips).toHaveCount(2);
    await button(timeline, 'Undo timeline edit').click();
    await expect(scopedExposure).toHaveValue('0.25');
    await expect(scopedVolume).toHaveValue('0.35');
    await button(timeline, 'Redo timeline edit').click();
    await expect(scopedExposure).toHaveValue('0');
    await scopedExposure.fill('.90');
    await scopedVolume.fill('.70');
    await videoClips.nth(0).click();
    await expect(clipLabel).toHaveText('Clip 01');
    await expect(scopedExposure).toHaveValue('0.25');
    await expect(scopedVolume).toHaveValue('0.35');
    await expect.poll(() => scopedVideo.evaluate(element => element.volume)).toBeCloseTo(.35, 2);
    await button(timeline, 'Play preview').click();
    await expect.poll(() => scopedVideo.evaluate(element => element.currentTime)).toBeGreaterThan(2);
    await expect.poll(() => scopedVideo.evaluate(element => element.volume)).toBeCloseTo(.7, 2);
    await expect.poll(async () => (await previewPixel(frame))[0]).toBeGreaterThan(130);
    await button(timeline, 'Pause preview').click();
    await videoClips.nth(1).click();
    await expect(clipLabel).toHaveText('Clip 02');
    await expect(scopedExposure).toHaveValue('0.9');
    await expect(scopedVolume).toHaveValue('0.7');
    await expect.poll(() => scopedVideo.evaluate(element => element.volume)).toBeCloseTo(.7, 2);
    await leave();
    await save();
    const framePixel = (second, x) => execFileSync(process.env.FORGE_MEDIA_FFMPEG,
      ['-v', 'error', '-ss', String(second), '-i', file('independent.mp4'), '-frames:v', '1',
        '-vf', 'crop=2:2:' + x + ':30,format=rgb24', '-f', 'rawvideo', '-'])[0];
    assert(framePixel(.5, 2) < 5, 'Only the cropped clip should have padding around the image');
    assert(framePixel(2.5, 2) > 50, 'The uncropped clip should retain its edges');
    assert(framePixel(2.5, 48) > framePixel(.5, 48) + 25, 'Exposure should differ between clips');
    const peakVolume = second => {
      const audio = execFileSync(process.env.FORGE_MEDIA_FFMPEG,
        ['-v', 'error', '-ss', String(second), '-i', file('independent.mp4'), '-map', '0:a:0', '-t', '0.2', '-f', 's16le', '-']);
      let peak = 0;
      for (let i = 0; i < audio.length; i += 2) peak = Math.max(peak, Math.abs(audio.readInt16LE(i)));
      return peak;
    };
    assert(peakVolume(.5) > 0 && peakVolume(2.5) > peakVolume(.5) * 1.7, 'Export must keep each clip volume');

    await open('grid.csv');
    const grid = editor.getByRole('grid');
    await expect(grid).toBeVisible();
    await expect(button(editor, 'Import')).toHaveCount(0);
    await expect(button(editor, 'Export')).toHaveCount(0);
    const a1 = grid.getByRole('gridcell', { name: /A2/ }).first();
    await a1.dblclick();
    const cell = grid.getByRole('textbox').last();
    await cell.fill('Edited');
    await cell.press('Enter');
    await ready();
    await leave();
    await expect(cardPreview.getByRole('cell', { name: 'Edited', exact: true })).toBeVisible();
    await save();
    assert.match(await readFile(file('grid.csv'), 'utf8'), /Edited/);

    await open('book.xlsx');
    const first = grid.getByRole('gridcell', { name: /^A1/ }).first();
    await first.dblclick();
    await cell.fill('Updated cell');
    await cell.press('Enter');
    await ready();
    await leave();
    await expect(cardPreview.getByRole('cell', { name: 'Updated cell', exact: true })).toBeVisible();
    await save();
    const savedTab = execFileSync('tar.exe', ['-xOf', file('book.xlsx'), 'xl/sharedStrings.xml'], { encoding: 'utf8' });
    assert.match(savedTab, /Updated cell/);

    await verifyPdfEditing();

    const docxPage = owner => owner.getByRole('img', { name: 'First page preview' });
    const sourcePage = docxPage(card(assets.get('letter.docx')));
    let originalDocxPage;
    await open('letter.docx', async () => {
      await expect(sourcePage).toBeVisible({ timeout: 18_000 });
      await expect(docxPage(cardPreview)).toBeVisible({ timeout: 18_000 });
      originalDocxPage = await sourcePage.getAttribute('src');
      await expect(docxPage(cardPreview)).toHaveAttribute('src', originalDocxPage);
      const pagePixels = await sourcePage.evaluate(async image => {
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        return { height: image.naturalHeight, width: image.naturalWidth,
          ink: context.getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 !== 3 && value < 160) };
      });
      assert(pagePixels.height > pagePixels.width && pagePixels.ink, JSON.stringify(pagePixels));
    });
    const word = editor.getByLabel('DOCX editor');
    await expect(word).toBeVisible();
    const paragraph = word.locator('.docx-page .layout-paragraph').first();
    await expect(paragraph).toContainText('Original letter', { timeout: 20_000 });
    await expect(word.locator('.docx-nav__toggle, .docx-nav__panel-shell')).toHaveCount(0);
    await expect(page.locator('.statusbar')).toHaveCount(0);
    await expect.poll(() => word.locator('.docx-editor__scroll-container').evaluate(
      element => Math.abs(element.getBoundingClientRect().bottom - window.innerHeight))).toBeLessThanOrEqual(1);
    const wordPage = word.locator('.docx-page').first();
    const wordViewport = word.locator('.docx-editor__scroll-container');
    const wordWidth = (await wordPage.boundingBox()).width;
    await zoomDocument(page, wordViewport, -120);
    await expect.poll(async () => (await wordPage.boundingBox()).width).toBeGreaterThan(wordWidth * 1.2);
    await zoomDocument(page, wordViewport, 120);
    await expect.poll(async () => (await wordPage.boundingBox()).width / wordWidth).toBeCloseTo(1, 2);
    await paragraph.getByText('Original letter').click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' modified');
    await ready();
    await leave();
    await expect(docxPage(cardPreview)).not.toHaveAttribute('src', originalDocxPage, { timeout: 18_000 });
    await expect(sourcePage).toHaveAttribute('src', originalDocxPage);
    await save();
    const savedWord = execFileSync('tar.exe', ['-xOf', file('letter.docx'), 'word/document.xml'], { encoding: 'utf8' });
    assert.match(savedWord, /modified/);
  }

  async function verifyRenderWorkflow() {
    const videoRenderLogs = () => value('logsPage', { before: null, query: 'Render Editor video', limit: 50 });
    const editorSignalIn = card(editorId).locator('.react-flow__handle.target[data-handleid="trigger"]');
    const editorSignalOut = card(editorId).locator('.react-flow__handle.source[data-handleid="signal"]');
    await open('sample.png');
    await leave();
    await expect(editorSignalIn).toHaveCount(0);
    await expect(editorSignalOut).toHaveCount(0);
    assert.equal((await connect(editorId, 'signal', saverId, 'trigger')).error.code, 'LINK_INCOMPATIBLE');
    await open('render-signal.mp4', async () => {
      await expect(editorSignalIn).toBeVisible();
      await expect(editorSignalOut).toBeVisible();
    });
    const transport = editor.getByRole('button', { name: /^(Play|Pause) preview$/ });
    await expect(transport).toBeEnabled();
    await transport.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(transport).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Space');
    await expect(transport).toHaveAccessibleName('Pause preview');
    await expect(transport).toHaveCSS('outline-style', 'none');
    await page.keyboard.press('Space');
    await expect(transport).toHaveAccessibleName('Play preview');
    const renderSelector = { projectId, nodeId: editorId, versionId: (await currentAsset('render-signal.mp4')).versionId };
    const exposure = editor.getByRole('slider', { name: 'Exposure', exact: true });
    await exposure.fill('.35');
    await exposure.press('Control+z');
    await expect(exposure).toHaveValue('0');
    await exposure.press('Control+Shift+z');
    await expect(exposure).toHaveValue('0.35');
    const rendersBeforePlayback = (await videoRenderLogs()).rows.length;
    await button(editor, 'Render').press('Space');
    await expect(transport).toHaveAccessibleName('Pause preview');
    await button(editor, 'Render').press('Space');
    await expect(transport).toHaveAccessibleName('Play preview');
    assert.equal((await videoRenderLogs()).rows.length, rendersBeforePlayback);
    await button(editor, 'Render').click();
    await expect(editor.getByRole('progressbar', { name: 'Render progress' })).toBeVisible();
    await expect(editor.getByText(/^Elapsed /)).toBeVisible();
    await expect(editor.getByText(/Estimating time left|Remaining ~/)).toBeVisible();
    await ready();
    await button(editor, 'Edit clips').click();
    await editor.getByRole('slider', { name: 'Grain', exact: true }).fill('.50');
    await editor.getByRole('slider', { name: 'Grain threshold', exact: true }).fill('.25');
    await editor.getByRole('slider', { name: 'Grain size', exact: true }).fill('3');
    await editor.getByRole('checkbox', { name: 'Colored grain' }).check();
    const prepared = await value('liveEditorOpen', renderSelector);
    await leave();
    await mustConnect(pulse, 'signal', editorId, 'trigger');
    await mustConnect(editorId, 'signal', saverId, 'trigger');

    const originalHash = sha(await readFile(file('render-signal.mp4')));
    await value('liveEditorUpdate', { ...renderSelector, change: { kind: 'media', recipe: { clips: [] } } });
    const failedRender = await value('runWorkflow', { projectId, nodeId: pulse });
    assert.equal(failedRender.failed, 1);
    assert.equal(failedRender.success, 0);
    assert.equal(sha(await readFile(file('render-signal.mp4'))), originalHash);
    await value('liveEditorUpdate', { ...renderSelector, change: { kind: 'media', recipe: prepared.recipe } });
    await page.evaluate(() => {
      window.editorRenderEvents = [];
      window.forge.project.onWorkflow(event => {
        if (event.nodeId && event.status) window.editorRenderEvents.push(event);
      });
    });
    const pulseRun = value('runWorkflow', { projectId, nodeId: pulse });
    await expect(card(editorId).getByRole('progressbar', { name: 'Render progress' })).toBeVisible();
    const renderedPulse = await pulseRun;
    assert.equal(renderedPulse.failed, 0);
    assert.equal(renderedPulse.success, 2);
    assert.notEqual(sha(await readFile(file('render-signal.mp4'))), originalHash);
    await expect.poll(async () => (await videoRenderLogs()).rows.map(row => row.details.operation)).toEqual(expect.arrayContaining([
      'editorRenderManual', 'editorRenderSignal',
    ]));
    const editorLogs = (await videoRenderLogs()).rows;
    const signalLog = editorLogs.find(row => row.correlationId === renderedPulse.pulse);
    assert.equal(signalLog?.outcome, 'success');
    assert.equal(signalLog.details.nodeId, editorId);
    assert.match(signalLog.details.renderBackend, /^(nvenc-cuda|nvenc|cpu-cuda|cpu)$/);
    assert.equal(typeof signalLog.details.renderFallback, 'boolean');
    assert.equal(editorLogs.find(row => row.correlationId === failedRender.pulse)?.error?.code, 'EDITOR_VIDEO_RENDER');
    const renderEvents = await page.evaluate(() => window.editorRenderEvents);
    const finished = renderEvents.findIndex(event => event.nodeId === editorId && event.status.state === 'done');
    const saving = renderEvents.findIndex(event => event.nodeId === saverId && event.status.state === 'running');
    assert(finished >= 0 && saving > finished, 'Saver should only run after the render succeeds');
    assert(renderEvents.some(event => event.nodeId === editorId && event.status.state === 'running' &&
      event.status.render?.fraction > 0 && Number.isFinite(event.status.render?.remainingMs)));
    const effectiveLinks = async () => {
      const view = await coreView();
      return view.resolvedLinks ?? view.space.links;
    };
    const activeLinks = (await effectiveLinks()).filter(link => link.dataType === 'Signal' &&
      (link.source.nodeId === editorId || link.target.nodeId === editorId));
    assert.equal(activeLinks.length, 2);
    await mustConnect(assets.get('notes.txt'), 'file', editorId, 'files');
    await refresh();
    await expect(editorSignalIn).toHaveCount(0);
    await expect(editorSignalOut).toHaveCount(0);
    assert(!(await effectiveLinks()).some(link => activeLinks.some(signalLink => signalLink.id === link.id)));
    await mustConnect(assets.get('render-signal.mp4'), 'file', editorId, 'files');
    await refresh();
    await expect(editorSignalIn).toBeVisible();
    await expect(editorSignalOut).toBeVisible();
    assert(activeLinks.every(signalLink => renderedPulse.view.space.links.some(link => link.id === signalLink.id)));
    assert((await effectiveLinks()).filter(link => activeLinks.some(signalLink => signalLink.id === link.id)).length === 2);
    await open('clip.mp4');
    await editor.getByRole('slider', { name: 'Exposure', exact: true }).fill('.45');
    await leave();
    const savedOnDemand = await value('runWorkflow', { projectId, nodeId: saverId });
    assert.equal(savedOnDemand.failed, 0);
    await expect.poll(async () => (await videoRenderLogs()).rows.find(row => row.correlationId === savedOnDemand.pulse)?.details.operation)
      .toBe('editorRenderSaver');
    const editorComponentLogs = await value('logsPage', { before: null, query: 'component:editor', limit: 50 });
    assert(editorComponentLogs.rows.some(row => row.correlationId === savedOnDemand.pulse && row.details.operation === 'editorRenderSaver'));

    const renders = (await videoRenderLogs()).rows.length;
    await open('clip.mp4');
    await exposure.fill('.6');
    await leave();
    assert.equal((await videoRenderLogs()).rows.length, renders);
    await open('clip.mp4');
    await expect(exposure).toHaveValue('0.6');
    await exposure.fill('.7');
    await button(page, 'New project').click();
    await expect.poll(async () => (await coreView()).space.projectId, {
      message: 'Activate the new draft project after saving the current Editor state', timeout: 15_000,
    }).not.toBe(projectId);
    await expect(editor).toHaveCount(0);
    assert.equal((await videoRenderLogs()).rows.length, renders);
  }

  async function verifyOpticsAndCopies() {
    const frame = editor.locator('.live-media-frame');
    const slider = name => editor.getByRole('slider', { name, exact: true });
    const color = name => editor.getByLabel(name, { exact: true });
    const photos = ['second.png', 'sample.png'];
    const samples = [[.05, .04], [.4, .06], [.96, .54], [.3, .45], [.4, .94], [.85, .86]];
    const pixels = async () => {
      // A slider event submits the new frame before Chromium presents it.
      await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return Promise.all(samples.map(sample => previewPixel(frame, sample)));
    };
    const differences = (left, right) => left.flatMap((pixel, index) =>
      pixel.slice(0, 3).map((channel, c) => Math.abs(channel - right[index][c])));
    const exportedPixels = (filename, width, height, second = 0) => {
      const bytes = execFileSync(process.env.FORGE_MEDIA_FFMPEG, ['-v', 'error', '-ss', String(second),
        '-i', filename, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1']);
      assert.equal(bytes.length, width * height * 4);
      return samples.map(([x, y]) => {
        const offset = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
        return [...bytes.subarray(offset, offset + 4)];
      });
    };
    async function editCopy(id, gesture) {
      const before = await coreView();
      const canvas = page.getByLabel('Space canvas', { exact: true });
      const head = card(id).locator('.card-head');
      const target = await canvas.evaluate(element => {
        const rect = element.getBoundingClientRect();
        for (const y of [.45, .65, .28, .8]) for (const x of [.72, .58, .32, .86]) {
          const point = { x: rect.left + rect.width * x, y: rect.top + rect.height * y };
          if (document.elementFromPoint(point.x, point.y)?.classList.contains('react-flow__pane')) return point;
        }
      });
      assert(target, 'Choose a free location for the copied Editor');
      if (gesture) {
        const bounds = await head.boundingBox();
        assert(bounds);
        await page.keyboard.down('Control');
        try {
          await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
          await page.mouse.down();
          await page.mouse.move(target.x, target.y, { steps: 8 });
          await expect(canvas.locator('.canvas-copy-preview')).toBeVisible();
        } finally {
          await page.mouse.up();
          await page.keyboard.up('Control');
        }
      } else {
        await head.click({ button: 'right' });
        await page.getByRole('menu', { name: 'Object actions' }).getByRole('menuitem', { name: 'Copy', exact: true }).click();
        await expectNoticeDetail(page, 'Copy', 'success', '1 object copied.');
        await page.mouse.click(target.x, target.y, { button: 'right' });
        await page.getByRole('menu', { name: 'Space actions' }).getByRole('menuitem', { name: 'Paste', exact: true }).click();
      }
      await expect.poll(async () => (await coreView()).space.nodes.length).toBe(before.space.nodes.length + 1);
      const after = await coreView();
      const newId = after.space.nodes.find(item => !before.space.nodes.some(prior => prior.id === item.id))?.id;
      assert(newId);
      assert(!after.space.links.some(link => link.target.nodeId === newId));
      return newId;
    }
    const select = async (id, name) => {
      await mustConnect(assets.get(name), 'file', id, 'files');
      await refresh();
      await openSpaceNode(page, card(id));
      await expect(editor).toBeVisible();
    };
    const opticsExports = path.join(folder, 'optics-exports');
    assert.equal((await apply({ kind: 'editWorkflow', id: saverId, config: { folder: 'optics-exports' } })).ok, true);
    await open(photos[0]);
    if (await button(editor, 'Reset edits').isEnabled()) await button(editor, 'Reset edits').click();
    await expect(slider('Gaussian blur')).toBeEnabled();
    await slider('Gaussian blur').fill('.025');
    await slider('Vignette darkness').fill('.62');
    await slider('Vignette coverage').fill('.87');
    await slider('Distortion').fill('-.21');
    await slider('Anamorphic squeeze').fill('1.16');
    await slider('Curvature X').fill('.14');
    await slider('Curvature Y').fill('-.09');
    await slider('Letterbox size').fill('.15');
    await color('Letterbox color').fill('#c04c30');
    await editor.getByRole('checkbox', { name: 'Letterbox bottom' }).uncheck();
    await slider('Pillarbox size').fill('.12');
    await color('Pillarbox color').fill('#2856a2');
    await editor.getByRole('checkbox', { name: 'Pillarbox left' }).uncheck();
    const tone = slider('Temperature');
    await tone.dispatchEvent('pointerdown', { button: 0 });
    await tone.fill('-.32');
    const surface = editor.locator('canvas[data-preview]:not([hidden])');
    await expect(surface).toHaveAttribute('data-preview', softwarePreview ? 'cpu' : /^(gpu|cpu)$/);
    console.log('Editor photo preview backend:', await surface.getAttribute('data-preview'));
    const interactive = await pixels();
    await tone.dispatchEvent('pointerup', { button: 0 });
    await ready();
    await expect(editor.locator('img[data-exact-result]')).toBeVisible();
    const published = await pixels();
    assert(Math.max(...differences(interactive, published)) <= 6, JSON.stringify({ interactive, published }));
    assert.deepEqual(published[1].slice(0, 3), [192, 76, 48], 'Top letterbox must have its selected color');
    assert.deepEqual(published[2].slice(0, 3), [40, 86, 162], 'Right pillarbox must have its selected color');
    assert.notDeepEqual(published[4].slice(0, 3), [192, 76, 48], 'Disabled bottom bar must leave the picture visible');
    assert.notDeepEqual(published[0].slice(0, 3), [40, 86, 162], 'Disabled left bar must leave the letterbox visible');
    const photoSrc = await editor.locator('img[data-exact-result]').getAttribute('src');
    await save();
    const photoExport = path.join(opticsExports, photos[0]);
    const photoState = await value('liveEditorOpen', { projectId, nodeId: editorId, versionId: (await currentAsset(photos[0])).versionId });
    assert.equal(photoState.preview, photoSrc);
    assert(Math.max(...differences(exportedPixels(photoExport, 160, 120), published)) <= 2);
    await button(editor, 'Crop & rotate').click();
    await button(editor, 'Crop left').press('Shift+ArrowRight');
    await editor.locator('.live-media-view').press('Enter');
    await ready();
    await leave();
    await expect(cardPreview.locator('img')).not.toHaveAttribute('src', photoSrc);
    const copy = await editCopy(editorId, true);
    await select(copy, photos[1]);
    await expect(slider('Gaussian blur')).toHaveValue('0.025');
    await expect(slider('Distortion')).toHaveValue('-0.21');
    await expect(color('Pillarbox color')).toHaveValue('#2856a2');
    const copyState = await value('liveEditorOpen', { projectId, nodeId: copy, versionId: (await currentAsset(photos[1])).versionId });
    assert.equal(copyState.recipe.left, undefined);
    await leave();
    await select(copy, photos[0]);
    await expect(slider('Gaussian blur')).toHaveValue('0.025');
    await leave();
    await select(copy, 'independent.mp4');
    await expect(slider('Distortion')).toHaveValue('0');
    await leave();
    await select(copy, photos[1]);
    await expect(slider('Gaussian blur')).toHaveValue('0');
    await leave();

    await open('independent.mp4');
    const independent = { projectId, nodeId: editorId, versionId: (await currentAsset('independent.mp4')).versionId };
    await value('liveEditorUpdate', { ...independent, change: { kind: 'media',
      recipe: { clips: [{ start: 0, end: 2 }, { start: 2, end: 4 }] } } });
    await leave();
    await open('independent.mp4');
    const clips = editor.locator('.editor-timeline-clip[data-lane="video"]');
    await expect(clips).toHaveCount(2);
    await clips.last().click();
    await slider('Distortion').fill('-.32');
    await slider('Anamorphic squeeze').fill('1.11');
    await slider('Curvature X').fill('.18');
    await slider('Curvature Y').fill('-.08');
    await slider('Gaussian blur').fill('.02');
    await slider('Vignette darkness').fill('.49');
    await slider('Vignette coverage').fill('.9');
    await slider('Letterbox size').fill('.14');
    await slider('Pillarbox size').fill('.13');
    await color('Letterbox color').fill('#d57d42');
    await color('Pillarbox color').fill('#2e58a0');
    await editor.getByRole('checkbox', { name: 'Letterbox bottom' }).uncheck();
    await editor.getByRole('checkbox', { name: 'Pillarbox left' }).uncheck();
    const video = editor.locator('.live-media-plane video');
    await expect(surface).toHaveAttribute('data-preview', softwarePreview ? 'cpu' : /^(gpu|cpu)$/);
    console.log('Editor video preview backend:', await surface.getAttribute('data-preview'));
    const timelineState = await value('liveEditorOpen', { projectId, nodeId: editorId, versionId: (await currentAsset('independent.mp4')).versionId });
    assert.equal(timelineState.recipe.clips[0].adjustments?.blur, undefined);
    assert.equal(timelineState.recipe.clips[1].adjustments.blur, .02);
    const liveVideo = await pixels();
    await button(editor, 'Render').click();
    await expect(button(editor, 'Edit clips')).toBeEnabled({ timeout: 30_000 });
    await expect.poll(() => video.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(2);
    const rendered = await value('liveEditorOpen', { projectId, nodeId: editorId, versionId: (await currentAsset('independent.mp4')).versionId });
    await expect(video).toHaveAttribute('src', rendered.preview);
    await video.evaluate(element => { element.currentTime = 3; });
    await expect.poll(() => video.evaluate(element => !element.seeking && Math.abs(element.currentTime - 3) < .1),
      { timeout: 5000 }).toBe(true);
    const renderedVideo = await pixels();
    assert(Math.max(...differences(liveVideo, renderedVideo)) <= 10, JSON.stringify({ liveVideo, renderedVideo }));
    await save();
    const videoExport = path.join(opticsExports, 'independent.mp4');
    const savedVideo = exportedPixels(videoExport, 96, 64, 3);
    assert(Math.max(...differences(savedVideo, renderedVideo)) <= 5, JSON.stringify({ savedVideo, renderedVideo }));
    await leave();
    await expect(cardVideo).toHaveAttribute('src', rendered.preview);
    const videoCopy = await editCopy(editorId);
    await select(videoCopy, 'clip.mp4');
    await expect(clips).toHaveCount(1);
    await expect(slider('Distortion')).toHaveValue('-0.32');
    await expect(slider('Gaussian blur')).toHaveValue('0.02');
    await expect(color('Letterbox color')).toHaveValue('#d57d42');
    await expect(editor.getByRole('checkbox', { name: 'Letterbox bottom' })).not.toBeChecked();
    await leave();
    assert.equal((await apply({ kind: 'editWorkflow', id: saverId, config: { folder: 'root' } })).ok, true);
    console.log('PASS: new photo and video effects, live and rendered pixels, Saver output, and copy presets.');
  }

  if (process.argv.includes('--pdf-editing')) {
    await verifyPdfEditing();
    console.log('PASS: PDF fit, cursor controls, and editing.');
  } else {
    const renderOnly = process.argv.includes('--render-workflow');
    const manualOnly = process.argv.includes('--manual-controls');
    const effectsOnly = process.argv.includes('--media-effects');
    const opticsOnly = process.argv.includes('--optics');
    if (opticsOnly) await verifyOpticsAndCopies();
    if (!opticsOnly && !renderOnly && !effectsOnly) await verifyManualControls();
    if (!opticsOnly && !renderOnly && !manualOnly) await verifyStableMediaEffects();
    if (!opticsOnly && !effectsOnly && !manualOnly) {
      if (!renderOnly) {
        await verifyEditingTools();
        await verifyOpticsAndCopies();
      }
      await verifyRenderWorkflow();
      console.log('PASS: Editor render workflow, signal ports, focus and diagnostics' + (renderOnly ? '' : ', and editing tools'));
    }
  }
  console.log('Editor evidence: ' + run);
} finally {
  const child = app.process();
  const closed = new Promise(resolve => child.once('exit', resolve));
  void app.evaluate(({ app }) => {
    setTimeout(() => app.exit(0), 20);
  }).catch(() => {});
  let timer;
  await Promise.race([closed, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
  clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) child.kill();
}
