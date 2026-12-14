import { chromeCommand, operationNotice, expectNoticeDetail, openSpaceNode } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'gallery-links-'));
const directory = path.join(run, 'Gallery qualification');
const profile = path.join(run, 'Profile');
const red = path.join(run, 'red.png');
const blue = path.join(run, 'blue.jpg');
const rejected = path.join(run, 'reject.txt');
const tiles = Array.from({ length: 25 }, (_, index) => path.join(run, 'tile-' + (index + 1) + '.webp'));

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile },
  });
  await app.evaluate(({ dialog }, locations) => {
    globalThis.galleryPicker = { files: [], observedTitle: '' };
    dialog.showOpenDialog = async (_owner, options) => {
      globalThis.galleryPicker.observedTitle = options.title;
      return { canceled: false, filePaths: options.properties.includes('openDirectory')
        ? [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project] : globalThis.galleryPicker.files };
    };
  }, { parent: run, project: directory });
  return app;
}

let app = await launch();
try {
  let page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  const plates = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const fixtures = [['#ff0000', 'png', 64, 36], ['#0000ff', 'jpeg', 32, 64],
      ...Array.from({ length: 25 }, (_, index) => ['rgb(0, ' + (181 + index * 3) + ', 0)', 'webp', 32, 32])];
    return fixtures.map(([color, format, width, height]) => {
      canvas.width = width;
      canvas.height = height;
      context.fillStyle = color;
      context.fillRect(0, 0, width, height);
      const uri = canvas.toDataURL('image/' + format);
      if (!uri.startsWith('data:image/' + format + ';base64,')) throw new Error('Unexpected test encoding');
      return uri.split(',')[1];
    });
  });
  await Promise.all([writeFile(red, Buffer.from(plates[0], 'base64')), writeFile(blue, Buffer.from(plates[1], 'base64')),
    writeFile(rejected, 'Not an image'), ...tiles.map((file, index) => writeFile(file, Buffer.from(plates[index + 2], 'base64')))]);

  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Gallery qualification');
  await page.getByRole('button', { name: 'Create project' }).click();
  await app.evaluate((_electron, files) => { globalThis.galleryPicker.files = files; }, [red]);
  await page.getByRole('button', { name: 'Import files', exact: true }).click();
  await expect(operationNotice(page, 'Import', 'success')).toBeVisible();
  const view = () => page.evaluate(() => window.forge.project.view()).then(reply => reply.value);
  await chromeCommand(page, 'New node', 'Gallery');
  await expect(page.getByText('2 objects · 0 links')).toBeVisible();
  await chromeCommand(page, 'New node', 'Palette');
  await expect(page.getByText('3 objects · 0 links')).toBeVisible();
  await chromeCommand(page, 'New node', 'Metadata Inspection');
  await expect(page.getByText('4 objects · 0 links')).toBeVisible();
  const first = await view();
  const gallery = first.space.nodes.find(node => node.content.typeId === 'forge.gallery');
  const palette = first.space.nodes.find(node => node.content.typeId === 'forge.palette');
  const metadata = first.space.nodes.find(node => node.content.typeId === 'forge.metadata');
  const redNode = first.space.nodes.find(node => node.content.kind === 'asset');
  const projectId = first.space.projectId;
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const port = (id, direction, name) => card(id).locator('.react-flow__handle.' + direction + '[data-handleid="' + name + '"]');
  const galleryImages = () => port(gallery.id, 'source', 'images');
  const galleryCount = () => port(gallery.id, 'source', 'imageCount');
  const paletteInput = () => port(palette.id, 'target', 'images');
  const fit = () => page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const galleryView = () => page.getByRole('region', { name: 'Gallery', exact: true });
  const tile = name => galleryView().getByRole('button', { name: 'Open image ' + name, exact: true });
  const tileAction = async (name, action) => {
    await tile(name).click({ button: 'right' });
    await page.getByRole('menu', { name: 'Gallery actions' }).getByRole('menuitem', { name: action, exact: true }).click();
  };
  await fit();
  // Keep Metadata beside Gallery so a full mosaic cannot cover the pointer target.
  const metadataHeader = card(metadata.id).locator('.card-head');
  await metadataHeader.hover({ position: { x: 32, y: 12 } });
  const headerBounds = await metadataHeader.boundingBox();
  assert.ok(headerBounds);
  await page.mouse.down();
  await page.mouse.move(headerBounds.x + 432, headerBounds.y + 12, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await view()).space.nodes.find(node => node.id === metadata.id).position.x)
    .toBeGreaterThan(metadata.position.x + 250);
  await fit();
  await openSpaceNode(page, card(gallery.id));
  await expect(galleryView().getByLabel('Media from Space')).toHaveCount(0);
  await expect(galleryView().getByRole('button', { name: 'Add media', exact: true })).toHaveCount(0);
  await galleryView().getByRole('button', { name: 'Import media', exact: true }).click();
  await expect(galleryView().getByRole('img', { name: 'red.png' })).toBeVisible();
  const aspectMatches = (mosaic, ratios) => mosaic.evaluate((element, expected) => {
    const tiles = [...element.querySelectorAll('.gallery-tile')];
    const relativeWidthsAndHeights = tiles.map(tile => {
      const rect = tile.getBoundingClientRect();
      return rect.width / rect.height;
    });
    return tiles.length === expected.length && relativeWidthsAndHeights.every((ratio, index) => Math.abs(ratio - expected[index]) < .02);
  }, ratios);
  const galleryList = galleryView().getByRole('list', { name: 'Gallery items' });
  assert.ok(await aspectMatches(galleryList, [64 / 36]));
  assert.ok(await galleryView().locator('.gallery-plain').evaluate(section => {
    const stage = section.querySelector('.gallery-mosaic').getBoundingClientRect();
    const tile = section.querySelector('.gallery-tile').getBoundingClientRect();
    const content = section.closest('.plain-content');
    return Math.abs(tile.width - stage.width) < 1 && Math.abs(tile.height - stage.height) < 1 &&
      stage.width === section.clientWidth && getComputedStyle(content).scrollbarWidth === 'none';
  }));
  const windowState = () => app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return { fullscreen: window.isFullScreen(), bounds: window.getBounds() };
  });
  const beforeViewer = await windowState();
  await tile('red.png').click();
  const viewer = page.getByRole('dialog', { name: 'red.png', exact: true });
  await expect.poll(async () => (await windowState()).fullscreen).toBe(true);
  await expect(viewer.getByRole('img', { name: 'red.png' })).toHaveAttribute('src', /^forge-image:\/\//);
  await expect.poll(() => viewer.getByRole('img').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  assert.ok(await viewer.evaluate(dialog => dialog.clientWidth === innerWidth && dialog.clientHeight === innerHeight));
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect.poll(windowState).toEqual(beforeViewer);
  await expect(tile('red.png')).toBeFocused();

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFullScreen(true));
  await expect.poll(async () => (await windowState()).fullscreen).toBe(true);
  await tile('red.png').click();
  await viewer.evaluate(element => element.dispatchEvent(new WheelEvent('wheel', { altKey: true, deltaY: 30, bubbles: true, cancelable: true })));
  await expect(viewer).toHaveCount(0);
  await expect.poll(async () => (await windowState()).fullscreen).toBe(true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFullScreen(false));
  await expect.poll(windowState).toEqual(beforeViewer);
  await app.evaluate((_electron, files) => { globalThis.galleryPicker.files = files; }, [blue, rejected, ...tiles]);
  await galleryView().getByRole('button', { name: 'Import media', exact: true }).click();
  await expectNoticeDetail(page, 'Import', 'partial', 'Imported 26 of 27 files.');
  assert.equal(await app.evaluate(() => globalThis.galleryPicker.observedTitle), 'Import media into Gallery');
  await expectNoticeDetail(page, 'Import', 'partial', 'Choose an image or video format supported by Gallery');
  await expect(galleryList.getByRole('listitem')).toHaveCount(27);
  await expect(galleryView().getByRole('button', { name: /^(Next|Previous) items$/ })).toHaveCount(0);
  await expect(tile('blue.jpg').getByRole('img')).toBeVisible();
  const initial = await page.evaluate(input => window.forge.project.galleryPage(input), {
    projectId, nodeId: gallery.id, offset: 0, limit: 2,
  });
  assert.deepEqual(initial.value.items.map(asset => asset.name), ['red.png', 'blue.jpg']);
  await tileAction('blue.jpg', 'Move earlier');
  await expect(galleryList.getByRole('listitem').first().getByRole('button')).toHaveAccessibleName('Open image blue.jpg');
  await tile('blue.jpg').click();
  const reorderedViewer = page.locator('dialog.file-viewer');
  await expect(reorderedViewer).toHaveAccessibleName('blue.jpg');
  await page.keyboard.press('ArrowLeft');
  await expect(reorderedViewer).toHaveAccessibleName('blue.jpg');
  await page.keyboard.press('ArrowRight');
  await expect(reorderedViewer).toHaveAccessibleName('red.png');
  await expect(reorderedViewer.locator('.file-viewer-layout')).toBeFocused();
  await expect(reorderedViewer.locator('header')).toHaveCSS('outline-style', 'none');
  await expect.poll(async () => (await windowState()).fullscreen).toBe(true);
  await page.keyboard.press('Escape');
  await expect(reorderedViewer).toHaveCount(0);
  await expect.poll(windowState).toEqual(beforeViewer);
  await expect(tile('red.png')).toBeFocused();
  await tileAction('blue.jpg', 'Delete photo');
  await expect(galleryList.getByRole('listitem')).toHaveCount(26);
  await expect(tile('blue.jpg')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(tile('blue.jpg')).toBeVisible();
  await page.keyboard.press('Control+Shift+z');
  await expect(galleryList.getByRole('listitem')).toHaveCount(26);
  await expect(tile('blue.jpg')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(tile('blue.jpg')).toBeVisible();
  await tile('tile-25.webp').scrollIntoViewIfNeeded();
  await expect(tile('tile-25.webp').getByRole('img')).toBeVisible();
  assert.ok(await galleryView().locator('.plain-content').evaluate(element => element.scrollTop > 0));
  const ratios = [32 / 64, 64 / 36, ...Array(25).fill(1)];
  assert.ok(await aspectMatches(galleryList, ratios));
  assert.ok(await galleryList.evaluate(list => [...list.querySelectorAll('.gallery-row')].every(row => {
    const rowBounds = row.getBoundingClientRect();
    const cells = [...row.children].map(cell => cell.getBoundingClientRect());
    return Math.abs(cells[0].left - rowBounds.left) < 1 && Math.abs(cells.at(-1).right - rowBounds.right) < 1 &&
      cells.every((cell, index) => !index || Math.abs(cell.left - cells[index - 1].right) < 1);
  })));
  await page.getByRole('button', { name: 'Back' }).click();

  const manager = () => page.getByRole('region', { name: 'Data Links' });
  await expect(card(gallery.id).getByText('Visuals', { exact: true })).toBeVisible();
  await expect(card(gallery.id).getByText('Image count', { exact: true })).toBeVisible();
  const mosaic = card(gallery.id).locator('.gallery-mosaic-preview');
  await expect(mosaic.locator('.gallery-tile')).toHaveCount(27);
  await expect(mosaic.locator('img')).toHaveCount(27);
  await expect(mosaic.locator('img').first()).toHaveCSS('object-fit', 'contain');
  assert.ok(await aspectMatches(mosaic, ratios));
  await expect(card(gallery.id).locator('.gallery-mosaic-preview')).toHaveCSS('pointer-events', 'none');
  const galleryHeader = card(gallery.id).locator('.card-head');
  await expect(galleryHeader.locator('.card-title')).toHaveText('Gallery');
  await expect(galleryHeader.locator(':scope > svg[aria-hidden="true"]')).toHaveCount(2);
  await expect(card(gallery.id).getByText('27 media items', { exact: true })).toHaveCount(0);
  assert.ok(await card(gallery.id).locator('article').evaluate(article => {
    const frame = article.getBoundingClientRect();
    const header = article.querySelector('.card-head').getBoundingClientRect();
    const preview = article.querySelector('.gallery-mosaic-preview').getBoundingClientRect();
    const first = article.querySelector('.gallery-tile img').getBoundingClientRect();
    const outputs = article.querySelector('.card-output-list').getBoundingClientRect();
    const scale = frame.width / article.offsetWidth;
    const border = parseFloat(getComputedStyle(article).borderLeftWidth) * scale;
    return Math.abs(preview.left - frame.left - border) < 1 && Math.abs(preview.top - header.bottom) < 1 &&
      Math.abs(frame.right - preview.right - border) < 1 && Math.abs(first.left - preview.left) < 1 &&
      Math.abs(first.top - preview.top) < 1 && outputs.top - preview.bottom >= 11 * scale;
  }));
  await openSpaceNode(page, card(gallery.id));
  await expect(galleryView()).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  for (const [id, label] of [[palette.id, 'Palette'], [metadata.id, 'Metadata']]) {
    await expect(card(id).locator('.card-input-label')).toHaveText(id === palette.id ? 'Media' : 'Files');
    await expect(card(id).locator('.card-output-label:not(.card-input-label)')).toHaveText(label);
    await expect(port(id, 'source', label.toLowerCase())).toBeVisible();
  }
  for (const handle of [galleryImages(), galleryCount()]) {
    await expect(handle).toHaveAttribute('data-connected', 'false');
    await expect(handle).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(handle).toHaveCSS('border-left-width', '1px');
  }
  await expect(paletteInput()).toHaveAttribute('data-connected', 'false');
  const paletteGlyph = paletteInput().locator('.space-port-circle');
  await expect(paletteGlyph).toBeVisible();
  await expect(paletteGlyph).toHaveCSS('fill', 'rgb(255, 255, 255)');
  await expect(paletteGlyph).toHaveCSS('stroke', 'rgb(17, 17, 16)');
  assert.equal(await paletteGlyph.evaluate(glyph => getComputedStyle(glyph).width),
    await paletteGlyph.evaluate(glyph => getComputedStyle(glyph).height));
  await chromeCommand(page, 'View', 'Data Links…');
  await manager().getByLabel('Source port').selectOption(gallery.id + ':images');
  await manager().getByLabel('Target port').selectOption(palette.id + ':images');
  await manager().getByRole('button', { name: 'Connect', exact: true }).press('Enter');
  await expect(manager().getByText('Gallery · Visuals → Palette · Media')).toBeVisible();
  await manager().getByRole('button', { name: 'Close links' }).click();
  await expect(galleryImages()).toHaveAttribute('data-connected', 'true');
  await expect(galleryImages()).toHaveCSS('background-color', 'rgb(17, 17, 16)');
  await expect(paletteInput()).toHaveAttribute('data-connected', 'true');
  await expect(paletteGlyph).toHaveCSS('fill', 'rgb(17, 17, 16)');
  await expect(galleryCount()).toHaveAttribute('data-connected', 'false');

  const source = port(redNode.id, 'source', 'file');
  const target = port(metadata.id, 'target', 'files');
  await fit();
  await expect(source).toBeVisible();
  await expect(target).toBeVisible();
  const dragLink = async (output, input) => {
    const [from, to] = await Promise.all([output.boundingBox(), input.boundingBox()]);
    assert.ok(from && to);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 16 });
    await page.mouse.up();
  };
  await dragLink(source, target);
  await expect(page.getByText('4 objects · 2 links')).toBeVisible();
  await expect(source).toHaveAttribute('data-connected', 'true');
  await expect(target).toHaveAttribute('data-connected', 'true');
  await expect(card(redNode.id).locator('.space-port.source')).toHaveCount(1);
  const linked = await view();
  const paletteLink = linked.space.links.find(link => link.target.nodeId === palette.id);
  const old = await page.evaluate(input => window.forge.project.linkedAssets(input), {
    projectId, targetId: palette.id, linkId: paletteLink.id, sourceRevision: initial.value.sourceRevision, offset: 0, limit: 1,
  });
  assert.equal(old.error.code, 'SOURCE_CHANGED');
  const entire = await page.evaluate(input => window.forge.project.linkedAssets(input), {
    projectId, targetId: palette.id, linkId: paletteLink.id, offset: 0, limit: 100,
  });
  assert.equal(entire.value.total, 27);
  assert.equal(entire.value.items[0].name, 'blue.jpg');
  assert.equal(entire.value.items.at(-1).name, 'tile-25.webp');
  const blueAsset = entire.value.items[0];
  assert.deepEqual(await readFile(path.join(directory, 'assets', 'asset-' + blueAsset.versionId + '.jpeg')), await readFile(blue));
  await openSpaceNode(page, card(metadata.id));
  await expect(page.getByRole('region', { name: 'Metadata result' }).locator('.metadata-hero-name')).toHaveText('red.png');
  await page.getByRole('button', { name: 'Back' }).click();
  const galleryPoint = await card(gallery.id).evaluate(node => {
    const bounds = node.getBoundingClientRect();
    for (let y = Math.max(0, bounds.top) + 8; y < Math.min(innerHeight, bounds.bottom); y += 16) {
      for (let x = Math.max(0, bounds.left) + 8; x < Math.min(innerWidth, bounds.right); x += 16) {
        const target = document.elementFromPoint(x, y);
        if (target?.closest('.react-flow__node') === node && !target.closest('.react-flow__handle')) return { x, y };
      }
    }
    return null;
  });
  assert.ok(galleryPoint, 'Choose a visible point on the Gallery card for its context menu');
  await page.mouse.click(galleryPoint.x, galleryPoint.y, { button: 'right' });
  await page.getByRole('menu', { name: 'Object actions' }).getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('3 objects · 1 links')).toBeVisible();
  await expect(card(gallery.id)).toHaveCount(0);
  await expect(paletteInput()).toHaveAttribute('data-connected', 'false');
  await expect(page.getByRole('region', { name: 'Confirm archive' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('4 objects · 2 links')).toBeVisible();
  await expect(galleryImages()).toHaveAttribute('data-connected', 'true');
  await expect(paletteInput()).toHaveAttribute('data-connected', 'true');
  const beforeRestart = await view();
  assert.deepEqual(beforeRestart.space.links, linked.space.links);

  await app.close();
  app = await launch();
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: 'Gallery qualification' }).click();
  await expect(page.getByText('4 objects · 2 links')).toBeVisible();
  await expect(galleryImages()).toHaveAttribute('data-connected', 'true');
  await expect(galleryCount()).toHaveAttribute('data-connected', 'false');
  assert.deepEqual((await view()).space, beforeRestart.space);
  await fit();
  await expect(card(palette.id)).toBeVisible();
  await openSpaceNode(page, card(palette.id));
  await expect(page.getByRole('region', { name: 'Palette result' })).toBeVisible();
  const restoredSource = await page.evaluate(input => window.forge.project.linkedAssets(input), {
    projectId, targetId: palette.id, linkId: paletteLink.id, offset: 0, limit: 100,
  });
  assert.deepEqual(restoredSource, entire);

  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await fit();
  const galleryInput = port(gallery.id, 'target', 'files');
  await expect(galleryInput).toHaveAttribute('data-connected', 'false');
  await dragLink(port(redNode.id, 'source', 'file'), galleryInput);
  await expect(page.getByText('4 objects · 3 links')).toBeVisible();
  await expect(galleryInput).toHaveAttribute('data-connected', 'true');
  const linkedGallery = await page.evaluate(input => window.forge.project.galleryPage(input), {
    projectId, nodeId: gallery.id, offset: 0, limit: 100,
  });
  assert.equal(linkedGallery.value.total, 27);
  assert.equal(linkedGallery.value.items.filter(asset => asset.versionId === redNode.content.asset.versionId).length, 1);

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    platform: process.platform, galleryImageCount: 27, directImportImageOnly: true, spacePickerRemoved: true, galleryInputFromPointerLink: true,
    orderAndSourceRevisionChanged: true, thumbnailsAndVerticalScrolling: true, keyboardLinkForm: true, pointerLink: true,
    metadataSourceRead: true, wholeGalleryLinkedAcrossPages: true, deleteAndUndoRestoredLinks: true, restartRestoredGraph: true,
    fullWidthMosaic: true, openOriginalAndEscape: true, nativeFullscreenAndWindowRestoration: true,
    deletePhotoUndoRedoInsideGallery: true, mosaicOnSpace: true,
    galleryHeaderAboveFlushMosaic: true, galleryOutputsBelowMosaic: true, mixedAspectRatios: true, fullMosaicOnSpace: true,
    beforeRestartRevision: beforeRestart.revision,
  }, null, 2) + '\n');
  console.log('Gallery and Data Links on Windows PASS. Evidence: ' + run);
} finally {
  await app.close();
}
