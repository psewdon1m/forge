import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, operationNotice } from './chrome-command.mjs';
import { formatBytes } from '../ui/src/byte-size.ts';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'file-pool-'));
const fixture = name => path.join(run, name);
const title = 'File import and Pool';

function storedZip(parts) {
  const local = [], toc = [];
  let offset = 0, length = 0;
  for (const [path, text] of Object.entries(parts)) {
    const name = Buffer.from(path), bytes = Buffer.from(text);
    const header = Buffer.alloc(30), entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    header.copy(entry, 16, 14, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, name, bytes);
    toc.push(entry, name);
    offset += header.length + name.length + bytes.length;
    length += entry.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(toc.length / 2, 8);
  end.writeUInt16LE(toc.length / 2, 10);
  end.writeUInt32LE(length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...toc, end]);
}

function audioSample(value) {
  const data = Buffer.alloc(1644, value);
  data.write('RIFF', 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(8000, 28);
  data.writeUInt16LE(1, 32);
  data.writeUInt16LE(8, 34);
  data.write('data', 36);
  data.writeUInt32LE(data.length - 44, 40);
  return data;
}

const app = await _electron.launch({ executablePath: electron, args: [root],
  env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: fixture('Profile') } });
try {
  await app.evaluate(({ BrowserWindow, dialog }, { run, canvas }) => {
    BrowserWindow.getAllWindows().find(window => !window.getParentWindow())?.webContents.setBackgroundThrottling(false);
    globalThis.importFixture = [];
    dialog.showOpenDialog = async (_window, options) => ({ canceled: false,
      filePaths: options.properties.includes('openDirectory') ? [run] : globalThis.importFixture });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: canvas });
  }, { run, canvas: fixture('exported.json') });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 24;
    const context = canvas.getContext('2d');
    context.fillStyle = '#4311ef';
    context.fillRect(0, 0, 48, 24);
    return canvas.toDataURL().split(',')[1];
  });
  const pdf = await app.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({ show: false });
    try {
      await window.loadURL('data:text/html,' + encodeURIComponent('<p>Page one</p><p style="break-before:page">Page two</p>'));
      return (await window.webContents.printToPDF({})).toString('base64');
    } finally { window.destroy(); }
  });
  const slide = text => '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:t>' + text + '</a:t></a:p></p:sld>';
  await Promise.all([
    writeFile(fixture('image.png'), Buffer.from(png, 'base64')),
    writeFile(fixture('pages.pdf'), Buffer.from(pdf, 'base64')),
    writeFile(fixture('text.md'), 'Shared text content'),
    writeFile(fixture('second.txt'), 'Another file'),
    writeFile(fixture('figures.csv'), 'Name,Value\nOne,1\n'),
    writeFile(fixture('graph.json'), '{ "format": "forge-scheme", "schemaVersion": 1 }'),
    writeFile(fixture('slides.pptx'), storedZip({
      '[Content_Types].xml': '<Types/>', 'ppt/presentation.xml': '<presentation/>',
      'ppt/slides/slide1.xml': slide('First slide'), 'ppt/slides/slide2.xml': slide('Second slide'),
    })),
  ]);
  const view = () => page.evaluate(() => window.forge.project.view()).then(reply => { assert.ok(reply.ok); return reply.value; });
  const picker = files => app.evaluate((_electron, files) => { globalThis.importFixture = files; }, files.map(fixture));
  const button = name => page.getByRole('button', { name, exact: true });
  const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const asset = async name => (await view()).space.nodes.find(node => node.content.asset?.name === name);
  const add = name => chromeCommand(page, 'Add object', 'Add ' + name);
  const enter = async id => {
    await button('Fit all').click();
    await card(id).press('Enter');
  };
  const apply = async change => {
    const { revision, space } = await view();
    return page.evaluate(input => window.forge.project.apply(input), {
      projectId: space.projectId, operationId: crypto.randomUUID(), baseRevision: revision, change,
    });
  };
  const connect = (source, portId, target, input) => apply({
    kind: 'connect', id: crypto.randomUUID(), source: { nodeId: source, portId }, target: { nodeId: target, portId: input },
  });

  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(title);
  await button('Create project').click();
  await picker(['image.png', 'text.md', 'second.txt', 'figures.csv', 'pages.pdf', 'slides.pptx']);
  await button('Import files').click();
  await expect(operationNotice(page, 'Import', 'success')).toBeVisible({ timeout: 45_000 });
  const image = await asset('image.png'), text = await asset('text.md');
  const deck = await asset('slides.pptx'), document = await asset('pages.pdf'), second = await asset('second.txt');
  assert.ok(image && text && deck && document);
  for (const node of [image, text, deck, document]) {
    await expect(card(node.id).locator('.react-flow__handle.source')).toHaveCount(1);
    await expect(card(node.id).locator('.react-flow__handle.source')).toHaveAttribute('data-handleid', 'file');
  }
  await button('Fit all').click();
  await expect(card(image.id).locator('img.asset-card-preview')).toBeVisible();
  await expect(card(document.id).locator('img.asset-card-preview')).toBeVisible();
  await expect(card(deck.id).locator('.asset-card-text')).toHaveText('First slide');
  const csv = await asset('figures.csv');
  await expect(card(csv.id).getByRole('table', { name: 'Table preview' })).toContainText('One');
  await enter(deck.id);
  let viewer = page.getByRole('dialog', { name: 'slides.pptx' });
  await expect(viewer.getByText('First slide')).toBeVisible();
  await button('Next page').click();
  await expect(viewer.getByText('Second slide')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await enter(document.id);
  viewer = page.getByRole('dialog', { name: 'pages.pdf' });
  await expect(viewer.getByLabel('Page 1')).toBeVisible();
  await button('Next page').click();
  await expect(viewer.getByLabel('Page 2')).toBeVisible();
  await viewer.evaluate(dialog => dialog.dispatchEvent(new WheelEvent('wheel', { altKey: true, deltaY: 30, bubbles: true, cancelable: true })));
  await expect(viewer).toHaveCount(0);

  await add('Scheme');
  const scheme = (await view()).space.nodes.find(node => node.content.typeId === 'forge.scheme');
  const getScheme = async () => JSON.parse((await view()).space.nodes.find(node => node.id === scheme.id).content.payload);
  await enter(scheme.id);
  await picker(['image.png', 'graph.json']);
  await button('Import files').click();
  await expect.poll(async () => (await getScheme()).elements.length, { timeout: 45_000 }).toBe(2);
  let graph = await getScheme();
  assert.equal(graph.elements.find(item => item.asset?.name === 'image.png').asset.versionId, image.content.asset.versionId);
  assert.equal(graph.elements.find(item => item.asset?.name === 'graph.json').kind, 'asset');
  const canvas = page.getByLabel('Scheme canvas', { exact: true });
  await expect(button('Import files')).toBeEnabled();
  await expect(canvas).toHaveAttribute('data-forge-file-drop', scheme.id);
  await button('Fit all').click();
  await expect(card(graph.elements.find(item => item.asset?.name === 'image.png').id).locator('img.asset-card-preview')).toBeVisible();
  await expect(card(graph.elements.find(item => item.asset?.name === 'graph.json').id).locator('.asset-card-text')).toContainText('forge-scheme');
  const box = await canvas.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', {
    type, x: box.x + 150, y: box.y + 170, data: { items: [], files: [fixture('text.md')], dragOperationsMask: 1 },
  });
  await cdp.detach();
  await expect.poll(async () => (await getScheme()).elements.length, { timeout: 45_000 }).toBe(3);
  graph = await getScheme();
  const embeddedText = graph.elements.find(item => item.asset?.name === 'text.md');
  assert.equal(embeddedText.asset.versionId, text.content.asset.versionId);
  await expect(card(embeddedText.id).locator('.react-flow__handle.source')).toHaveAttribute('data-handleid', 'text');
  await page.getByRole('button', { name: 'Open text.md', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'text.md' }).getByText('Shared text content')).toBeVisible();
  await page.keyboard.press('Escape');
  await button('Save canvas').click();
  await expect.poll(async () => {
    try { return JSON.parse(await readFile(fixture('exported.json'), 'utf8')).document.elements.length; } catch { return 0; }
  }).toBe(3);
  await button('Back').click();

  await add('Pool');
  await add('Palette');
  const space = await view();
  const pool = space.space.nodes.find(node => node.content.typeId === 'forge.pool');
  const palette = space.space.nodes.find(node => node.content.typeId === 'forge.palette');
  assert.ok((await connect(image.id, 'file', pool.id, 'assets')).ok);
  const attached = await connect(pool.id, 'out', palette.id, 'images');
  assert.ok(attached.ok, JSON.stringify(attached.error));
  assert.ok((await connect(text.id, 'file', pool.id, 'assets')).ok);
  assert.ok((await connect(second.id, 'file', pool.id, 'assets')).ok);
  assert.equal((await connect(image.id, 'file', pool.id, 'assets')).ok, false);
  const contents = await page.evaluate(input => window.forge.project.poolContents(input),
    { projectId: space.space.projectId, nodeId: pool.id });
  assert.ok(contents.ok, JSON.stringify(contents.error));
  assert.deepEqual(contents.value.files.map(file => file.name), ['image.png', 'text.md', 'second.txt']);
  assert.equal(contents.value.text, 'Shared text content\nAnother file');
  const counter = crypto.randomUUID();
  assert.ok((await apply({ kind: 'add', node: { id: counter, position: { x: 100, y: 500 }, label: 'Pool count',
    content: { kind: 'note', text: 'Count' } } })).ok);
  assert.ok((await connect(pool.id, 'count', counter, 'text')).ok);
  const countLink = (await view()).space.links.find(link => link.target.nodeId === counter);
  const count = await page.evaluate(input => window.forge.project.linkedText(input),
    { projectId: space.space.projectId, targetId: counter, linkId: countLink.id });
  assert.equal(count.value?.text, '3');
  const tabularPool = crypto.randomUUID();
  const dataset = crypto.randomUUID();
  const workbookPool = crypto.randomUUID();
  const mergedDataset = crypto.randomUUID();
  for (const id of [tabularPool, dataset, workbookPool, mergedDataset]) {
    const typeId = id === dataset || id === mergedDataset ? 'forge.dataset' : 'forge.pool';
    const payload = typeId === 'forge.dataset' ? '{"columns":[],"rows":[]}' : 'null';
    assert.ok((await apply({ kind: 'add', node: { id, position: { x: 590, y: 530 }, label: typeId.slice(6),
      content: { kind: 'portal', plainId: crypto.randomUUID(), typeId, schemaVersion: 1, payload } } })).ok);
  }
  assert.ok((await connect((await asset('figures.csv')).id, 'file', tabularPool, 'assets')).ok);
  assert.ok((await connect(tabularPool, 'out', dataset, 'data')).ok);
  assert.ok((await connect(dataset, 'rows', workbookPool, 'assets')).ok);
  assert.ok((await connect(workbookPool, 'out', mergedDataset, 'data')).ok);
  const workbook = await page.evaluate(input => window.forge.project.datasetWorkbook(input),
    { projectId: space.space.projectId, nodeId: mergedDataset });
  assert.ok(workbook.ok, JSON.stringify(workbook.error));
  assert.ok(workbook.value.workbook.sheets.some(sheet => sheet.name === 'figures'));
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await enter(pool.id);
  const pooled = page.getByLabel('Pool contents', { exact: true });
  await expect(pooled.getByText('3 files')).toBeVisible();
  await pooled.getByRole('button', { name: 'second.txt' }).click();
  const pooledViewer = page.getByRole('dialog', { name: 'second.txt' });
  await expect(pooledViewer.getByText('Another file')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pooledViewer).toHaveCount(0);
  await button('Back').click();

  const videoFixtures = path.join(root, 'tests', 'fixtures', 'gallery-video');
  await Promise.all([
    copyFile(path.join(videoFixtures, 'swatches-h264.mp4'), fixture('video.mp4')),
    copyFile(path.join(videoFixtures, 'swatches-vp8.webm'), fixture('motion.webm')),
    writeFile(fixture('sound.wav'), audioSample(127)),
    writeFile(fixture('voice.wav'), audioSample(128)),
  ]);
  await picker(['video.mp4', 'motion.webm', 'sound.wav', 'voice.wav']);
  await button('Import files').click();
  await expect.poll(async () => (await asset('voice.wav'))?.content.asset.format).toBe('wav');
  const video = await asset('video.mp4'), motion = await asset('motion.webm');
  const sound = await asset('sound.wav'), voice = await asset('voice.wav');
  async function mediaNode(type, payload = null, position = { x: 100, y: 75 }) {
    const id = crypto.randomUUID();
    const added = await apply({ kind: 'add', node: { id, label: type, position,
      content: { kind: 'portal', typeId: 'forge.' + type, plainId: crypto.randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload) } } });
    assert.ok(added.ok, JSON.stringify(added.error));
    return id;
  }
  const connectMedia = async (...args) => {
    const reply = await connect(...args);
    assert.ok(reply.ok, JSON.stringify(reply.error));
  };
  const mediaIn = id => page.evaluate(input => window.forge.project.poolContents(input), { projectId: space.space.projectId, nodeId: id });
  const mediaGallery = await mediaNode('gallery', { items: [] });
  const videosFirst = await mediaNode('pool');
  const galleryFirst = await mediaNode('pool');
  const audio = await mediaNode('pool');
  const relay = await mediaNode('junction', 'FileCollection');
  await connectMedia(image.id, 'file', mediaGallery, 'files');
  await connectMedia(video.id, 'file', mediaGallery, 'files');
  await connectMedia(video.id, 'file', videosFirst, 'assets');
  await connectMedia(motion.id, 'file', videosFirst, 'assets');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button('Fit all').click();
  await expect(card(mediaGallery).getByText('Visuals', { exact: true })).toBeVisible();
  await chromeCommand(page, 'View', 'Data Links…');
  const manager = page.getByRole('region', { name: 'Data Links', exact: true });
  await manager.getByLabel('Source port').selectOption(mediaGallery + ':images');
  await manager.getByLabel('Target port').selectOption(videosFirst + ':assets');
  await manager.getByRole('button', { name: 'Connect', exact: true }).press('Enter');
  await expect.poll(async () => (await view()).space.links.some(link =>
    link.source.nodeId === mediaGallery && link.target.nodeId === videosFirst)).toBe(true);
  await manager.getByRole('button', { name: 'Close links' }).click();
  await connectMedia(mediaGallery, 'images', galleryFirst, 'assets');
  await connectMedia(video.id, 'file', relay, 'in');
  await connectMedia(relay, 'out', galleryFirst, 'assets');
  await connectMedia(motion.id, 'file', galleryFirst, 'assets');
  for (const id of [videosFirst, galleryFirst]) {
    const contents = await mediaIn(id);
    assert.ok(contents.ok, JSON.stringify(contents.error));
    assert.deepEqual(contents.value.files.map(file => file.name).sort(), ['image.png', 'motion.webm', 'video.mp4']);
    await connectMedia(sound.id, 'file', id, 'assets');
    assert.equal((await mediaIn(id)).value.files.length, 4);
  }
  await connectMedia(sound.id, 'file', audio, 'assets');
  await connectMedia(voice.id, 'file', audio, 'assets');
  await connectMedia(deck.id, 'file', audio, 'assets');
  await connectMedia(voice.id, 'file', relay, 'in');
  assert.deepEqual((await mediaIn(audio)).value.files.map(file => file.name), ['sound.wav', 'voice.wav', 'slides.pptx']);

  const directoryPath = path.join(run, title, 'Mixed');
  await mkdir(directoryPath);
  for (const name of ['image.png', 'video.mp4', 'motion.webm', 'sound.wav', 'pages.pdf', 'figures.csv']) {
    await copyFile(fixture(name), path.join(directoryPath, name));
  }
  const directory = await mediaNode('directory', { folder: ['Mixed'] }, { x: 100, y: 750 });
  const mixed = await mediaNode('pool', null, { x: 460, y: 750 });
  const comparison = await mediaNode('comparison', {}, { x: 840, y: 650 });
  const mixedPalette = await mediaNode('palette', {}, { x: 840, y: 900 });
  const mixedDataset = await mediaNode('dataset', { columns: [], rows: [] }, { x: 840, y: 1100 });
  await connectMedia(directory, 'files', mixed, 'assets');
  await connectMedia(image.id, 'file', mixed, 'assets');
  await connectMedia(mixed, 'out', comparison, 'sources');
  await connectMedia(mixed, 'out', mixedPalette, 'images');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button('Fit all').click();
  const freeOutput = card(mixed).locator('.react-flow__handle.source[data-handleid="out"]');
  const tableInput = card(mixedDataset).locator('.react-flow__handle.target[data-handleid="data"]');
  const outlet = await freeOutput.boundingBox();
  const inlet = await tableInput.boundingBox();
  await page.mouse.move(outlet.x + outlet.width / 2, outlet.y + outlet.height / 2);
  await page.mouse.down();
  await page.mouse.move(inlet.x + inlet.width / 2, inlet.y + inlet.height / 2, { steps: 16 });
  await page.mouse.up();
  await expect(card(mixed).getByText('Tables', { exact: true })).toBeVisible();
  const routes = (await view()).space.links.filter(link => link.source.nodeId === mixed);
  assert.equal(routes.length, 3);
  assert.ok(routes.every(link => link.dataType === 'FileCollection'));
  const mediaLink = routes.find(link => link.target.nodeId === comparison);
  const projectId = space.space.projectId;
  const media = await page.evaluate(input => window.forge.project.comparisonMedia(input),
    { projectId, targetId: comparison, linkId: mediaLink.id });
  assert.ok(media.ok, JSON.stringify(media.error));
  assert.deepEqual(media.value.items.map(file => file.name).sort(), ['Mixed/image.png', 'Mixed/motion.webm', 'Mixed/video.mp4', 'image.png']);
  const tables = await page.evaluate(input => window.forge.project.datasetWorkbook(input), { projectId, nodeId: mixedDataset });
  assert.ok(tables.ok, JSON.stringify(tables.error));
  assert.ok(tables.value.workbook.sheets.some(sheet => sheet.name === 'figures'));
  await expect(card(mixed).getByText('Visuals', { exact: true })).toHaveCount(2);
  await expect(card(mixed).getByText('Tables', { exact: true })).toHaveCount(1);
  await expect(card(mixed).locator('.react-flow__handle.source[data-handleid="out"]')).toHaveAttribute('data-connected', 'false');
  for (const route of routes) {
    await expect(card(mixed).locator(`.react-flow__handle.source[data-handleid="pool-${route.id}"]`)).toHaveAttribute('data-connected', 'true');
  }
  await enter(comparison);
  const comparisonPlain = page.getByRole('region', { name: 'Comparison', exact: true });
  await comparisonPlain.getByRole('button', { name: 'Mixed/video.mp4', exact: true }).click();
  await comparisonPlain.getByRole('button', { name: 'Choose file B' }).click();
  await comparisonPlain.getByRole('button', { name: 'Mixed/motion.webm', exact: true }).click();
  await expect(comparisonPlain.getByRole('button', { name: 'Play comparison' })).toBeEnabled({ timeout: 25_000 });
  await comparisonPlain.getByRole('button', { name: 'Play comparison' }).click();
  await expect.poll(() => comparisonPlain.locator('.comparison-stage video').evaluateAll(videos =>
    videos.length === 2 && videos.every(video => video.currentTime > .08))).toBe(true);
  await button('Back').click();
  await expect.poll(async () => {
    const status = await page.evaluate(input => window.forge.project.paletteStatus(input), { projectId, targetId: mixedPalette });
    return status.ok && status.value.latest?.itemCount;
  }, { timeout: 30_000 }).toBe(4);
  const paletteStatus = await page.evaluate(input => window.forge.project.paletteStatus(input), { projectId, targetId: mixedPalette });
  const colors = await page.evaluate(input => window.forge.project.paletteFiles(input),
    { projectId, targetId: mixedPalette, resultId: paletteStatus.value.latest.id, offset: 0, limit: 20 });
  assert.deepEqual(colors.value.files.map(file => file.asset.name).sort(), media.value.items.map(file => file.name).sort());

  const mixedGallery = await mediaNode('gallery', { items: [] });
  await connectMedia(mixed, 'out', mixedGallery, 'files');
  const galleryItems = JSON.parse((await view()).space.nodes.find(node => node.id === mixedGallery).content.payload).items;
  assert.equal(galleryItems.length, 4);

  const oneVisualPath = path.join(run, title, 'One visual');
  await mkdir(oneVisualPath);
  await copyFile(fixture('image.png'), path.join(oneVisualPath, 'image.png'));
  await copyFile(fixture('pages.pdf'), path.join(oneVisualPath, 'pages.pdf'));
  const scopeDirectory = await mediaNode('directory', { folder: ['One visual'] }, { x: 1200, y: 750 });
  const scopePool = await mediaNode('pool', null, { x: 1490, y: 750 });
  const histogram = await mediaNode('histogram', {}, { x: 1770, y: 750 });
  await connectMedia(scopeDirectory, 'files', scopePool, 'assets');
  await connectMedia(scopePool, 'out', histogram, 'media');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button('Fit all').click();
  await expect(card(histogram).locator('.space-scope-status')).toContainText('48 × 24');

  const sizePool = await mediaNode('pool', null, { x: 460, y: 1000 });
  await connectMedia(mixed, 'out', sizePool, 'assets');
  await connectMedia(image.id, 'file', sizePool, 'assets');
  await connectMedia(sizePool, 'totalSize', counter, 'text');
  const sizeLink = (await view()).space.links.find(link => link.source.nodeId === sizePool && link.source.portId === 'totalSize');
  const readSize = () => page.evaluate(input => window.forge.project.linkedText(input),
    { projectId, targetId: counter, linkId: sizeLink.id });
  const mixedBytes = (await mediaIn(mixed)).value.files.reduce((sum, file) => sum + file.bytes, 0);
  const size = await readSize();
  assert.equal(size.value.text, String(mixedBytes));
  assert.equal(size.value.displayText, 'Total size ' + formatBytes(mixedBytes));
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button('Fit all').click();
  const linkedSize = card(counter).locator('.note-linked-value', { hasText: 'Total size' });
  await expect(linkedSize).toHaveText(size.value.displayText);
  await writeFile(path.join(directoryPath, 'extra.txt'), 'A'.repeat(100_000));
  await expect(linkedSize).toHaveText('Total size ' + formatBytes(mixedBytes + 100_000));
  console.log('Shared files, mixed Pool outputs, Directory media, tables and nested total size PASS.');
} finally {
  await app.close();
}
