import { chromeCommand, expectNoticeDetail } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { formatBytes } from '../ui/src/byte-size.ts';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const temporary = path.join(root, '.local', 'qualification');
await mkdir(temporary, { recursive: true });
const run = await mkdtemp(path.join(temporary, 'gallery-video-'));
const archive = path.join(run, 'gallery.zip');
const picture = path.join(run, 'Still.png');
const gif = path.join(run, 'Animated.gif');
const invalid = path.join(run, 'Invalid.mp4');
const names = ['swatches-vp8.webm', 'swatches-vp9.webm', 'swatches-h264.mp4', 'swatches-h264.mov'];
const clips = names.slice(0, 3).map(name => path.join(root, 'tests', 'fixtures', 'gallery-video', name));
const quickTime = path.join(run, names[3]);
const movie = Buffer.from(await readFile(clips[2]));
const fileTypeSize = movie.readUInt32BE(0);
assert.equal(movie.toString('ascii', 4, 8), 'ftyp');
movie.write('qt  ', 8, 'ascii');
for (let offset = 16; offset < fileTypeSize; offset += 4) movie.write('qt  ', offset, 'ascii');
await writeFile(quickTime, movie);
clips.push(quickTime);
// A red frame followed by a blue frame, at 120 ms each.
await writeFile(gif, Buffer.from(
  '47494638396101000100800000ff00000000ff21ff0b4e45545343415045322e300301000000' +
  '21f904000c0000002c000000000100010000020244010021f904000c0000002c00000000010001000002024c01003b',
  'hex',
));
await writeFile(invalid, Buffer.alloc(22, 7));

const button = (area, label) => area.getByRole('button', { name: label, exact: true });
const api = (page, method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
function value(reply) {
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}
const view = page => api(page, 'view').then(value);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function launch(profile) {
  const app = await _electron.launch({ executablePath, args: [root, '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding'], timeout: 20_000, env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, profile),
  } });
  await app.evaluate(({ dialog }, archive) => {
    globalThis.galleryVideoFiles = [];
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: globalThis.galleryVideoFiles });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: archive });
  }, archive);
  return app;
}
const choose = (app, files) => app.evaluate((_, files) => { globalThis.galleryVideoFiles = files; }, files);

async function openCard(page, id) {
  await button(page, 'Fit all').click();
  await page.locator(`.react-flow__node[data-id="${id}"]`).press('Enter');
}
async function checkImport(page, outcome, message) {
  await expectNoticeDetail(page, 'Import', outcome, message);
}
async function assertPoster(gallery, name) {
  const poster = gallery.getByRole('img', { name: 'Poster for ' + name, exact: true });
  await expect(poster).toBeVisible({ timeout: 25_000 });
  const proof = await poster.evaluate(async element => {
    await element.decode();
    const canvas = document.createElement('canvas');
    canvas.width = element.naturalWidth;
    canvas.height = element.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(element, 0, 0);
    const left = [...context.getImageData(15, 20, 1, 1).data];
    const right = [...context.getImageData(100, 20, 1, 1).data];
    return { width: canvas.width, height: canvas.height, left, right };
  });
  assert.deepEqual([proof.width, proof.height], [128, 64]);
  assert.ok(proof.left[0] > 150 && proof.left[2] < 100);
  assert.ok(proof.right[2] > 100 && proof.right[0] < 100);
  return proof;
}
async function assertPlayback(area, name) {
  const player = area.getByRole('region', { name: 'Video player' });
  const video = player.locator('video');
  await expect(video).toBeVisible();
  await expect(video).toHaveAttribute('aria-label', name);
  await expect(player.locator('.space-video-picture')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(video).toHaveCSS('object-fit', 'contain');
  await expect.poll(() => video.evaluate(element => element.readyState), { timeout: 8000 }).toBeGreaterThanOrEqual(1);
  assert.equal(await video.evaluate(element => element.videoWidth), 128);
  assert.equal(await video.evaluate(element => element.videoHeight), 64);
  await button(player, 'Center axes').click();
  await expect(player.locator('[data-guide=axes]')).toBeAttached();
  await button(player, 'Flip horizontally').click();
  await expect(video).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
  await button(player, 'Flip horizontally').click();
  await button(player, 'Center axes').click();
  await video.evaluate(async element => { element.muted = true; await element.play(); });
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 5000 }).toBeGreaterThan(0.08);
  await video.evaluate(element => { element.pause(); element.currentTime = 1.25; });
  await expect.poll(() => video.evaluate(element => !element.seeking && Math.abs(element.currentTime - 1.25) < 0.12))
    .toBe(true);
  const src = await video.getAttribute('src');
  assert.match(src, /^forge-video:\/\/play\/[a-f0-9-]{36}$/);
  return src;
}
const videoResponseStatus = (app, src) =>
  app.evaluate((_electron, url) => globalThis.forgeQualification.videoResponseStatus(url), src);

let app;
try {
  app = await launch('First profile');
  let page = await app.firstWindow();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 20;
    canvas.height = 20;
    const context = canvas.getContext('2d');
    context.fillStyle = '#35794b';
    context.fillRect(0, 0, 20, 20);
    return canvas.toDataURL().split(',')[1];
  });
  await writeFile(picture, Buffer.from(png, 'base64'));
  await choose(app, [run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Video qualification');
  await button(page, 'Create project').click();
  await choose(app, [clips[2]]);
  await button(page, 'Import files').click();
  await checkImport(page, 'success', 'Imported 1 of 1 files');
  await chromeCommand(page, 'Add object', 'Add Gallery');
  await chromeCommand(page, 'Add object', 'Add Palette');
  await expect(page.getByText('3 objects · 0 links')).toBeVisible();
  const created = await view(page);
  const source = created.space.nodes.find(node => node.content.kind === 'asset');
  const galleryId = created.space.nodes.find(node => node.content.typeId === 'forge.gallery').id;
  const paletteId = created.space.nodes.find(node => node.content.typeId === 'forge.palette').id;
  const projectId = created.space.projectId;
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await links.getByLabel('Source port').selectOption(source.id + ':file');
  await links.getByLabel('Target port').selectOption(galleryId + ':files');
  await button(links, 'Connect').click();
  await expect(page.getByText('3 objects · 1 links')).toBeVisible();
  await button(links, 'Close links').click();
  const galleryCard = page.locator('.react-flow__node[data-id="' + galleryId + '"]');
  await expect(galleryCard.locator('.space-port.target[data-handleid="files"]')).toHaveAttribute('data-connected', 'true');
  await openCard(page, galleryId);
  const gallery = () => page.getByRole('region', { name: 'Gallery', exact: true });
  await expect(gallery().getByRole('listitem')).toHaveCount(1);
  const pane = await gallery().boundingBox();
  assert.ok(pane);
  const drop = { x: Math.floor(pane.x + 10), y: Math.floor(pane.y + 14),
    data: { items: [], files: [picture, gif, clips[0], clips[1], clips[3], invalid], dragOperationsMask: 1 } };
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', ...drop });
    await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', ...drop });
    await expect(gallery()).toHaveAttribute('data-dragging-media', 'true');
    await cdp.send('Input.dispatchDragEvent', { type: 'drop', ...drop });
    await expect(gallery()).not.toHaveAttribute('data-dragging-media', 'true');
  } finally { await cdp.detach(); }
  await checkImport(page, 'partial', 'Invalid MP4 video container');
  await checkImport(page, 'partial', 'Imported 5 of 6 files');
  await expect(gallery().getByRole('img', { name: 'Still.png', exact: true })).toBeVisible();
  const gifViewer = page.getByRole('dialog', { name: 'Animated.gif', exact: true });
  const network = await page.context().newCDPSession(page);
  try {
    const responses = new Map();
    network.on('Network.responseReceived', ({ requestId, response }) => {
      if (response.url.startsWith('forge-video://document/') && response.mimeType === 'image/gif') responses.set(response.url, requestId);
    });
    await network.send('Network.enable');
    await button(gallery(), 'Open image Animated.gif').click();
    const gifCanvas = gifViewer.locator('canvas[aria-label="Animated.gif"]');
    await expect(gifCanvas).toBeVisible();
    const pixel = () => gifCanvas.evaluate(canvas => [...canvas.getContext('2d').getImageData(0, 0, 1, 1).data]);
    await expect(button(gifViewer, 'Play animation')).toBeVisible();
    await expect.poll(pixel).toEqual([255, 0, 0, 255]);
    assert.equal(await gifCanvas.evaluate(canvas => canvas.width), 1);
    await page.keyboard.press('Space');
    await expect(button(gifViewer, 'Pause animation')).toBeVisible();
    await expect.poll(async () => Number(await gifViewer.getByRole('slider', { name: 'Seek animation' }).inputValue())).toBeGreaterThan(0);
    await page.keyboard.press('Space');
    await expect(button(gifViewer, 'Play animation')).toBeVisible();
    await gifViewer.getByRole('slider', { name: 'Seek animation' }).press('End');
    await expect.poll(pixel).toEqual([0, 0, 255, 255]);
    await expect.poll(() => responses.size).toBe(1);
    const response = await network.send('Network.getResponseBody', { requestId: responses.values().next().value });
    assert.equal(response.base64Encoded, true);
    const original = Buffer.from(response.body, 'base64');
    assert.equal(digest(original), digest(await readFile(gif)));
    const colors = await page.evaluate(async data => {
      const decoder = new ImageDecoder({ type: 'image/gif', data: new Uint8Array(data) });
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      try {
        await decoder.tracks.ready;
        const colors = [];
        for (let index = 0; index < decoder.tracks.selectedTrack.frameCount; index += 1) {
          const { image } = await decoder.decode({ frameIndex: index });
          context.drawImage(image, 0, 0);
          image.close();
          colors.push([...context.getImageData(0, 0, 1, 1).data]);
        }
        return colors;
      } finally {
        decoder.close();
      }
    }, [...original]);
    assert.deepEqual(colors, [[255, 0, 0, 255], [0, 0, 255, 255]]);
  } finally {
    await network.detach();
  }
  await page.keyboard.press('Escape');
  await expect(gifViewer).toHaveCount(0);
  const posters = {};
  for (const name of names) posters[name] = await assertPoster(gallery(), name);
  const media = value(await api(page, 'galleryPage', { projectId, nodeId: galleryId, offset: 0, limit: 24 }));
  assert.deepEqual(media.items.map(item => item.format), ['mp4', 'png', 'gif', 'webm', 'webm', 'mov']);
  assert.equal(media.items[0].versionId, source.content.asset.versionId);

  const orderedNames = media.items.map(item => item.name);
  await button(gallery(), 'Open video ' + orderedNames[0]).click();
  const browsing = page.locator('dialog.file-viewer');
  const browsingDialog = await browsing.elementHandle();
  assert.ok(browsingDialog);
  const initialVideo = await assertPlayback(browsing, orderedNames[0]);
  await page.keyboard.press('ArrowLeft');
  await expect(browsing).toHaveAccessibleName(orderedNames[0]);
  const timeline = browsing.getByRole('slider', { name: 'Seek video' });
  const seekBefore = Number(await timeline.inputValue());
  await timeline.press('ArrowRight');
  await expect(browsing).toHaveAccessibleName(orderedNames[0]);
  await expect.poll(async () => Number(await timeline.inputValue())).toBeGreaterThan(seekBefore);
  await button(browsing, 'Play video').focus();
  for (const name of orderedNames.slice(1)) {
    await page.keyboard.press('ArrowRight');
    await expect(browsing).toHaveAccessibleName(name);
    assert.equal(await browsingDialog.evaluate(dialog => dialog.isConnected && dialog.open), true);
    if (name === 'Still.png') await browsing.getByRole('img', { name, exact: true }).click();
  }
  await expect.poll(() => videoResponseStatus(app, initialVideo)).toBe(404);
  await page.keyboard.press('ArrowRight');
  await expect(browsing).toHaveAccessibleName(orderedNames.at(-1));
  for (const name of orderedNames.slice(1, -1).reverse()) {
    await page.keyboard.press('ArrowLeft');
    await expect(browsing).toHaveAccessibleName(name);
  }
  await page.keyboard.press('Escape');
  await expect(browsing).toHaveCount(0);
  await expect(button(gallery(), 'Open image Still.png')).toBeFocused();

  for (const name of names) {
    await button(gallery(), 'Open video ' + name).click();
    const viewer = page.getByRole('dialog', { name, exact: true });
    const src = await assertPlayback(viewer, name);
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect.poll(() => videoResponseStatus(app, src), { message: 'Closed video URL for ' + name }).toBe(404);
  }
  assert.equal(await app.evaluate(({ session }) => session.fromPartition('forge-video-other').protocol.isProtocolHandled('forge-video')), false);

  await button(page, 'Back').click();
  await chromeCommand(page, 'View', 'Data Links…');
  await links.getByLabel('Source port').selectOption(source.id + ':file');
  await links.getByLabel('Target port').selectOption(paletteId + ':images');
  await button(links, 'Connect').click();
  await expect(links.getByText(names[2] + ' · files → Palette · Media', { exact: true })).toBeVisible();
  await button(links, 'Close links').click();

  await button(page, 'Fit all').click();
  const inline = page.locator(`.react-flow__node[data-id="${source.id}"]`).getByRole('region', { name: 'Video preview', exact: true });
  const inlineVideo = inline.locator('video');
  const seek = inline.getByRole('slider', { name: 'Seek video' });
  await expect(inlineVideo).toBeVisible();
  await expect.poll(() => inlineVideo.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(2);
  assert.equal(await inlineVideo.evaluate(element => element.paused && element.currentTime < .12), true);
  await button(inline, 'Play video').click();
  await expect.poll(() => inlineVideo.evaluate(element => element.currentTime)).toBeGreaterThan(.08);
  assert.equal(await inlineVideo.evaluate(element => element.muted && !element.controls), true);
  await button(inline, 'Pause video').click();
  await expect(button(inline, 'Play video')).toBeVisible();
  await seek.press('Home');
  await expect.poll(() => inlineVideo.evaluate(element => element.paused && !element.seeking && element.currentTime < .12)).toBe(true);
  const paused = await inlineVideo.evaluate(element => element.currentTime);
  await seek.press('End');
  await expect.poll(() => inlineVideo.evaluate(element => element.paused && !element.seeking &&
    Math.abs(element.currentTime - element.duration) < .12)).toBe(true);
  assert.ok(Math.abs(await inlineVideo.evaluate(element => element.currentTime) - paused) > .15);
  await seek.press('Home');
  await expect.poll(() => inlineVideo.evaluate(element => element.paused && !element.seeking && element.currentTime < .12)).toBe(true);
  const inlineSrc = await inlineVideo.getAttribute('src');
  assert.equal(await videoResponseStatus(app, inlineSrc), 206);

  await openCard(page, source.id);
  const file = page.getByRole('dialog', { name: names[2], exact: true });
  await expect(inlineVideo).toHaveCount(0);
  await expect.poll(() => videoResponseStatus(app, inlineSrc),
    { message: 'Preview resources are released on leaving Space' }).toBe(404);
  await assertPlayback(file, names[2]);
  await page.keyboard.press('Escape');
  await expect(file).toHaveCount(0);
  await expect.poll(async () => {
    const { state, latest } = value(await api(page, 'paletteStatus', { projectId, targetId: paletteId }));
    return state === 'current' && latest.itemCount === 1 &&
      Math.abs(latest.frameTimeUs - 1_250_000) < 120_000 && latest.aggregate.length > 0;
  }, { timeout: 10_000 }).toBe(true);

  await chromeCommand(page, 'View', 'Data Links…');
  await links.getByLabel('Source port').selectOption(galleryId + ':images');
  await links.getByLabel('Target port').selectOption(paletteId + ':images');
  await button(links, 'Connect').click();
  await expect(links.getByText('Gallery · Visuals → Palette · Media', { exact: true })).toBeVisible();
  await button(links, 'Close links').click();
  const connected = (await view(page)).space.links.find(item => item.target.nodeId === paletteId).id;
  const asImages = value(await api(page, 'linkedAssets', { projectId, targetId: paletteId, linkId: connected, offset: 0, limit: 24 }));
  assert.deepEqual(asImages.items.map(item => item.name), ['Still.png', 'Animated.gif']);
  assert.equal(asImages.sourceRevision, media.sourceRevision);
  await openCard(page, paletteId);
  const palette = page.getByRole('region', { name: 'Palette analysis' });
  await expect(palette.getByText('4 videos skipped', { exact: true })).toBeVisible();
  const result = value(await api(page, 'paletteStatus', { projectId, targetId: paletteId })).latest;
  assert.equal(result.itemCount, 2);
  assert.equal(result.skippedVideos, 4);
  assert.deepEqual(new Set(result.aggregate.map(color => color.hex)), new Set(['#35794B', '#FF0000']));
  await button(page, 'Back').click();
  await button(page, 'Add note').click();
  const noteEditor = page.getByRole('textbox', { name: 'Note text' });
  await noteEditor.fill('Still images');
  await noteEditor.press('Escape');
  await expect.poll(async () => (await view(page)).space.nodes.some(node => node.content.text === 'Still images')).toBe(true);
  const note = (await view(page)).space.nodes.find(node => node.content.text === 'Still images');
  await chromeCommand(page, 'View', 'Data Links…');
  await links.getByLabel('Source port').selectOption(galleryId + ':imageCount');
  await links.getByLabel('Target port').selectOption(note.id + ':text');
  await button(links, 'Connect').click();
  await expect(links.getByText('Gallery · Image count → Untitled note · text', { exact: true })).toBeVisible();
  await button(links, 'Close links').click();
  await button(page, 'Fit all').click();
  await expect(page.locator('.note-linked-value')).toHaveText('Image count 2');
  const fileSizes = await Promise.all([picture, gif, ...clips].map(file => stat(file)));
  const totalSize = fileSizes.reduce((sum, file) => sum + file.size, 0);
  await chromeCommand(page, 'View', 'Data Links…');
  await links.getByLabel('Source port').selectOption(galleryId + ':totalSize');
  await links.getByLabel('Target port').selectOption(note.id + ':text');
  await button(links, 'Connect').click();
  await expect(links.getByText('Gallery · Total size → Untitled note · text', { exact: true })).toBeVisible();
  await button(links, 'Close links').click();
  await expect(page.locator('.note-linked-value')).toHaveText(['Image count 2', 'Total size ' + formatBytes(totalSize)]);
  value(await api(page, 'exportBackup', { projectId, baseRevision: (await view(page)).revision }));
  await app.close();

  app = await launch('Restored profile');
  page = await app.firstWindow();
  await choose(app, [archive]);
  const inspection = value(await api(page, 'inspectBackup'));
  await choose(app, [run]);
  const restored = value(await api(page, 'restoreBackup', inspection.token));
  const restoredDirectory = path.join(run, restored.folder);
  await choose(app, [restoredDirectory]);
  await chromeCommand(page, 'File', 'Projects');
  await button(page, 'Open project').click();
  await expect(page.getByRole('heading', { name: 'Video qualification' })).toBeVisible();
  const newId = (await view(page)).space.projectId;
  assert.notEqual(newId, projectId);
  const restoredMedia = value(await api(page, 'galleryPage', { projectId: newId, nodeId: galleryId, offset: 0, limit: 24 }));
  assert.deepEqual(restoredMedia, media);
  const restoredGif = restoredMedia.items.find(item => item.format === 'gif');
  assert.equal(digest(await readFile(path.join(restoredDirectory, 'assets', 'asset-' + restoredGif.versionId + '.gif'))),
    digest(await readFile(gif)));
  const checksums = {};
  for (const item of restoredMedia.items.filter(item => names.includes(item.name))) {
    checksums[item.name] = digest(await readFile(path.join(restoredDirectory, 'assets', 'asset-' + item.versionId + '.' + item.format)));
    assert.equal(checksums[item.name], item.sha256);
    assert.equal(checksums[item.name], digest(await readFile(clips[names.indexOf(item.name)])));
  }
  await openCard(page, galleryId);
  await assertPoster(gallery(), names[2]);
  await button(gallery(), 'Open video ' + names[2]).click();
  const captured = await assertPlayback(page.getByRole('dialog', { name: names[2], exact: true }), names[2]);
  const latest = await view(page);
  const sizeLink = latest.space.links.find(link => link.source.portId === 'totalSize');
  const readSize = async () => value(await api(page, 'linkedText', { projectId: newId, targetId: note.id, linkId: sizeLink.id })).text;
  assert.equal(await readSize(), String(totalSize));
  const remaining = restoredMedia.items.filter(item => item.name !== names[2]).map(({ assetId, versionId }) => ({ assetId, versionId }));
  value(await api(page, 'apply', { projectId: newId, operationId: randomUUID(), baseRevision: latest.revision,
    change: { kind: 'editGallery', id: galleryId, items: remaining } }));
  assert.equal(await readSize(), String(totalSize - (await stat(clips[2])).size));
  await expect.poll(() => videoResponseStatus(app, captured)).toBe(404);
  const stale = await api(page, 'videoOpen', { projectId: newId, nodeId: galleryId, sourceRevision: restoredMedia.sourceRevision,
    versionId: restoredMedia.items.find(item => item.name === names[2]).versionId, format: 'mp4' });
  assert.equal(stale.error.code, 'SOURCE_CHANGED');

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    outcome: 'PASS', posters, clipBytesPreservedSha256: checksums, archiveSha256: digest(await readFile(archive)),
    profilesPlayedAndSeeked: ['VP8/Opus', 'VP9/Opus', 'MP4 H.264/AAC', 'MOV H.264/AAC'],
    galleryMediaDropped: true, gifAnimatedAndRestored: true,
    invalidContainerRejected: true, standaloneFilePlayed: true, revokedOnCloseAndRemoval: true, otherSessionDenied: true,
    paletteImageCount: result.itemCount, paletteSkippedVideos: result.skippedVideos, galleryRestored: true, imageCountSentToNote: true,
    totalSizeSentToNote: totalSize, totalSizeUpdatedAfterRemoval: true,
  }, null, 2) + '\n');
  console.log('Gallery video, posters, seeking, Palette and restore PASS. Evidence: ' + run);
} finally {
  await app?.close();
}
