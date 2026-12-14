import { chromeCommand, expectNoticeDetail, openSpaceNode } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'metadata-'));
const project = path.join(run, 'Metadata qualification');
const profile = path.join(run, 'Profile');

// Synthetic EXIF with primary, GPS and thumbnail IFDs.
function cameraExif(thumbnail) {
  const make = Buffer.from('Forge Camera\0');
  const model = Buffer.from('Qualification Lens\0');
  const primaryOffset = 8;
  const gpsOffset = primaryOffset + 54;
  const latOffset = gpsOffset + 54;
  const lonOffset = latOffset + 24;
  const makeOffset = lonOffset + 24;
  const modelOffset = makeOffset + make.length;
  const thumbnailIfd = modelOffset + model.length;
  const thumbnailOffset = thumbnailIfd + 30;
  const tiff = Buffer.alloc(thumbnailOffset + thumbnail.length);
  tiff.write('II');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(primaryOffset, 4);
  function ifd(offset, entries) {
    tiff.writeUInt16LE(entries.length, offset);
    entries.forEach(([tag, type, count, value], index) => {
      const field = offset + 2 + index * 12;
      tiff.writeUInt16LE(tag, field);
      tiff.writeUInt16LE(type, field + 2);
      tiff.writeUInt32LE(count, field + 4);
      tiff.writeUInt32LE(value, field + 8);
    });
  }
  ifd(primaryOffset, [
    [0x010f, 2, make.length, makeOffset],
    [0x0110, 2, model.length, modelOffset],
    [0x0112, 3, 1, 6],
    [0x8825, 4, 1, gpsOffset],
  ]);
  tiff.writeUInt32LE(thumbnailIfd, primaryOffset + 50);
  ifd(gpsOffset, [
    [1, 2, 2, 'N'.charCodeAt()],
    [2, 5, 3, latOffset],
    [3, 2, 2, 'W'.charCodeAt()],
    [4, 5, 3, lonOffset],
  ]);
  ifd(thumbnailIfd, [
    [0x0201, 4, 1, thumbnailOffset],
    [0x0202, 4, 1, thumbnail.length],
  ]);
  for (const [offset, parts] of [[latOffset, [45, 30, 0]], [lonOffset, [122, 45, 0]]]) {
    parts.forEach((part, index) => {
      tiff.writeUInt32LE(part, offset + index * 8);
      tiff.writeUInt32LE(1, offset + index * 8 + 4);
    });
  }
  make.copy(tiff, makeOffset);
  model.copy(tiff, modelOffset);
  thumbnail.copy(tiff, thumbnailOffset);
  return tiff;
}

function jpegWithExif(jpeg, tiff) {
  assert.deepEqual(jpeg.subarray(0, 2), Buffer.from([0xff, 0xd8]));
  const exif = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
  const segment = Buffer.from([0xff, 0xe1, 0, 0]);
  segment.writeUInt16BE(exif.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), segment, exif, jpeg.subarray(2)]);
}

function previewPdf() {
  const paint = '0.8 0.2 0.1 rg 0 0 100 140 re f';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 140] /Resources << >> /Contents 4 0 R >>',
    '<< /Length ' + paint.length + ' >>\nstream\n' + paint + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const xref = ['0000000000 65535 f '];
  for (const [index, object] of objects.entries()) {
    xref.push(String(pdf.length).padStart(10, '0') + ' 00000 n ');
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  return pdf + 'xref\n0 ' + xref.length + '\n' + xref.join('\n') +
    '\ntrailer\n<< /Root 1 0 R /Size ' + xref.length + ' >>\nstartxref\n' + pdf.length + '\n%%EOF\n';
}

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile },
  });
  const window = await app.browserWindow(await app.firstWindow());
  await window.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await window.dispose();
  await app.evaluate(({ dialog }, locations) => {
    globalThis.metadataPicker = [];
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false,
      filePaths: options.properties.includes('openDirectory')
        ? [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project] : globalThis.metadataPicker,
    });
    dialog.showSaveDialog = async (_owner, options) => ({
      canceled: false,
      filePath: locations.exports[options.title],
    });
  }, { parent: run, project, exports: {
    'Export inspection summary': path.join(run, 'metadata-raw.json'),
    'Export embedded asset': path.join(run, 'embedded.jpg'),
    'Export evidence summary': path.join(run, 'metadata-forensic.json'),
    'Export recovered resource': path.join(run, 'recovered.png'),
  } });
  return app;
}

let app = await launch();
try {
  let page = await app.firstWindow();
  const images = (await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const variants = [[64, 36, 'jpeg'], [33, 21, 'jpeg'],
      ...Array.from({ length: 24 }, () => [19, 11, 'png'])];
    return variants.map(([width, height, format], index) => {
      canvas.width = width;
      canvas.height = height;
      context.fillStyle = '#345bab';
      context.fillRect(0, 0, width, height);
      if (format === 'png') {
        context.fillStyle = 'rgb(' + index + ', 0, 0)';
        context.fillRect(0, 0, 1, 1);
      }
      return canvas.toDataURL('image/' + format).split(',')[1];
    });
  })).map(bytes => Buffer.from(bytes, 'base64'));
  const camera = path.join(run, 'camera.jpg');
  const replacement = path.join(run, 'replacement.jpg');
  const damaged = path.join(run, 'damaged-exif.jpg');
  const tiles = Array.from({ length: 24 }, (_, index) => path.join(run, 'tile-' + (index + 1) + '.png'));
  await Promise.all([
    writeFile(camera, jpegWithExif(images[0], cameraExif(images[1]))),
    writeFile(replacement, images[1]),
    writeFile(damaged, jpegWithExif(images[0], Buffer.from('Unreadable fixture block'))),
    ...tiles.map((file, index) => writeFile(file, images[index + 2])),
  ]);
  if (process.env.FORGE_METADATA_EXIFTOOL) {
    execFileSync(process.env.FORGE_METADATA_EXIFTOOL, [
      '-overwrite_original', '-XMP-dc:Identifier=forge-test-raw-identifier', camera,
    ], { windowsHide: true });
  }
  await appendFile(camera, images[2]);
  await writeFile(camera + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.test/camera.jpg\r\n');
  await writeFile(path.join(run, 'camera.xmp'), '<xmpmeta/>');

  const view = () => page.evaluate(() => window.forge.project.view()).then(reply => reply.value);
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const heroName = id => card(id).locator('.metadata-hero-name');
  const back = () => page.getByRole('button', { name: 'Back', exact: true }).click();
  const choose = files => app.evaluate((_electron, files) => { globalThis.metadataPicker = files; }, files);
  const controls = () => page.getByRole('region', { name: 'Metadata analysis', exact: true });
  const result = () => page.getByRole('region', { name: 'Metadata result', exact: true });
  const fields = () => result().getByRole('region', { name: 'Selected file fields' });
  const status = input => page.evaluate(input => window.forge.project.metadataStatus(input), input).then(reply => reply.value);
  const rows = input => page.evaluate(input => window.forge.project.metadataFiles(input), input).then(reply => reply.value);
  async function imported(count) {
    await expectNoticeDetail(page, 'Import', 'success', 'Imported ' + count + ' of ' + count + ' files.');
  }
  async function connect(source, target, label) {
    await chromeCommand(page, 'View', 'Data Links…');
    const links = page.getByRole('region', { name: 'Data Links' });
    await links.getByLabel('Source port').selectOption(source);
    await links.getByLabel('Target port').selectOption(target);
    await links.getByRole('button', { name: 'Connect', exact: true }).press('Enter');
    await expect(links.getByText(label, { exact: true })).toBeVisible();
    await links.getByRole('button', { name: 'Close links' }).click();
  }

  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Metadata qualification');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await choose([camera]);
  await page.getByRole('button', { name: 'Import files', exact: true }).click();
  await imported(1);
  await chromeCommand(page, 'New node', 'Metadata Inspection');
  await expect(page.getByText('2 objects · 0 links')).toBeVisible();
  const created = await view();
  const file = created.space.nodes.find(node => node.content.kind === 'asset');
  const metadata = created.space.nodes.find(node => node.content.typeId === 'forge.metadata');
  const target = { projectId: created.space.projectId, targetId: metadata.id };
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await connect(file.id + ':file', metadata.id + ':files', 'camera.jpg · files → Metadata Inspection · files');
  await expect(heroName(metadata.id)).toHaveText('camera.jpg', { timeout: 15_000 });
  await card(metadata.id).press('Enter');
  await expect(controls().getByRole('button', { name: /Calculate|Check source/ })).toHaveCount(0);
  await expect.poll(async () => (await status(target)).state).toBe('current');
  await expect(fields().locator('.metadata-properties').getByText('64 × 36 px', { exact: true })).toBeVisible();
  await expect(fields().getByText('MIME type', { exact: true })).toBeVisible();
  await expect(fields().getByText('Filesystem created', { exact: true })).toHaveCount(0);
  await fields().getByRole('button', { name: 'Camera', exact: true }).click();
  await expect(fields().getByText('Forge Camera', { exact: true })).toBeVisible();
  await expect(fields().getByText('Qualification Lens', { exact: true })).toBeVisible();
  await fields().getByRole('button', { name: 'General', exact: true }).click();
  const first = (await status(target)).latest;
  const firstRows = await rows({ ...target, resultId: first.id, offset: 0, limit: 1 });
  assert.equal(firstRows.files[0].asset.versionId, file.content.asset.versionId);
  assert.equal(firstRows.files[0].image.locationAvailable, true);
  assert.equal(Object.hasOwn(firstRows.files[0].image, 'latitude'), false);
  assert.equal(Object.hasOwn(firstRows.files[0].image, 'longitude'), false);
  await expect(fields().getByText('Latitude', { exact: true })).toHaveCount(0);
  await fields().getByRole('button', { name: 'Show EXIF location' }).click();
  await expect(fields().getByText('45.500000°', { exact: true })).toBeVisible();
  await expect(fields().getByText('-122.750000°', { exact: true })).toBeVisible();
  await fields().getByRole('button', { name: 'Hide EXIF location' }).click();
  await expect(fields().getByText('Latitude', { exact: true })).toHaveCount(0);
  await fields().getByRole('button', { name: 'Origin', exact: true }).click();
  await expect(fields().getByText('https://example.test/camera.jpg', { exact: true })).toHaveCount(0);
  await fields().getByRole('button', { name: 'Show import source' }).click();
  await expect(fields().getByText('https://example.test/camera.jpg', { exact: true })).toBeVisible();
  await expect(fields().getByText('camera.xmp', { exact: true })).toBeVisible();
  const originPanel = fields().getByRole('region', { name: 'Import source', exact: true });
  const originStatus = await fields().getByRole('status', { name: 'Origin status' }).boundingBox();
  const originButton = await originPanel.getByRole('button', { name: 'Hide import source' }).boundingBox();
  assert(originButton.y - (originStatus.y + originStatus.height) >= 7);
  const observationRows = originPanel.getByRole('region', { name: 'First observation' }).locator('dl > div');
  assert(await observationRows.count() > 3);
  await writeFile(camera + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.test/updated.jpg\r\n');
  await expect.poll(async () => {
    const origin = await page.evaluate(input => window.forge.project.metadataOrigin(input), {
      ...target, resultId: first.id, versionId: file.content.asset.versionId,
    });
    return origin.ok && origin.value[0]?.last.state.zone.hostUrl;
  }, { timeout: 12_000 }).toBe('https://example.test/updated.jpg');
  assert.equal((await view()).revision, first.projectRevision);
  await fields().getByRole('button', { name: 'Raw tags', exact: true }).click();
  await fields().getByRole('button', { name: 'Re-run Deep' }).click();
  await fields().getByRole('button', { name: 'Export inspection summary' }).click();
  await expect(fields().getByText('Inspection summary exported.', { exact: true })).toBeVisible();
  const exported = await readFile(path.join(run, 'metadata-raw.json'), 'utf8');
  assert.doesNotMatch(exported, /45\.5\b|-122\.75\b|GPSLatitude|GPSLongitude|example\.test/);
  assert.doesNotMatch(exported, /forge-test-raw-identifier/);
  assert(!exported.includes(file.content.asset.sha256));
  assert.equal(JSON.parse(exported).kind, 'deep');
  if (process.env.FORGE_METADATA_EXIFTOOL) {
    await fields().getByText('Show private extracted tags', { exact: true }).first().click();
    await expect(fields().getByText(/forge-test-raw-identifier/u)).toBeVisible();
  }
  await fields().getByRole('button', { name: 'Structure', exact: true }).click();
  await expect(fields().getByRole('status', { name: 'Structure status' })).toContainText('Partial');
  await expect(fields().getByRole('table', { name: 'Binary blocks' })
    .getByRole('rowheader', { name: 'APP1 EXIF' })).toBeVisible();
  await expect(fields().getByRole('table', { name: 'Binary blocks' })
    .getByRole('rowheader', { name: 'Unverified JPEG trailing data' })).toBeVisible();
  await fields().getByRole('button', { name: 'Coverage', exact: true }).click();
  await expect(fields().getByText('File · JPEG segments · Partial', { exact: true })).toBeVisible();
  await fields().getByRole('button', { name: 'Embedded assets', exact: true }).click();
  await fields().getByRole('button', { name: /thumbnail.*jpg/i }).click();
  await fields().getByRole('button', { name: 'Export embedded asset' }).click();
  await expect(fields().getByText('Embedded asset exported.', { exact: true })).toBeVisible();
  assert.deepEqual(await readFile(path.join(run, 'embedded.jpg')), images[1]);
  await fields().getByRole('button', { name: 'Forensic', exact: true }).click();
  const forensic = fields().getByRole('region', { name: 'Forensic analysis' });
  await forensic.getByRole('button', { name: 'Re-run Forensic' }).click();
  await expect(forensic.locator('summary').filter({ hasText: 'Bytes after the logical file end' })).toContainText('Observed', { timeout: 15_000 });
  await expect(forensic.getByText(/^Zone\.Identifier present · changed/)).toBeVisible();
  const runAgain = await forensic.getByRole('button', { name: 'Re-run Forensic' }).boundingBox();
  const forensicExport = await forensic.getByRole('button', { name: 'Export evidence summary' }).boundingBox();
  assert(forensicExport.x - (runAgain.x + runAgain.width) >= 7);
  await forensic.getByRole('button', { name: /^Export recovered-\d+\.png$/ }).click();
  await expect(forensic.getByRole('status')).toHaveText('Recovered resource exported.');
  assert.deepEqual(await readFile(path.join(run, 'recovered.png')), images[2]);
  await forensic.getByRole('button', { name: 'Export evidence summary' }).click();
  await expect(forensic.getByRole('status')).toHaveText('Evidence summary exported.');
  const forensicText = await readFile(path.join(run, 'metadata-forensic.json'), 'utf8');
  assert.doesNotMatch(forensicText, /45\.5\b|-122\.75\b|GPSLatitude|GPSLongitude|example\.test|camera\.xmp/);
  const evidence = JSON.parse(forensicText);
  assert.equal(evidence.kind, 'forensic');
  assert.equal(evidence.downloadMarker, 'present');
  assert(evidence.counts.some(([kind, amount]) => kind === 'forensicFindings' && amount > 0));
  assert(!evidence.origin);
  await back();
  await openSpaceNode(page, card(metadata.id));
  await fields().getByRole('button', { name: 'Forensic', exact: true }).click();
  await expect(forensic.getByRole('button', { name: 'Export evidence summary' })).toBeVisible();
  await back();
  await expect(card(metadata.id).locator('.metadata-hero-name')).toHaveText('camera.jpg');
  await expect(card(metadata.id).locator('.metadata-hero-media img')).toBeVisible();

  await choose([replacement]);
  const replaced = await page.evaluate(input => window.forge.project.replaceAsset(input), {
    projectId: target.projectId, nodeId: file.id, versionId: file.content.asset.versionId,
    baseRevision: (await view()).revision, operationId: randomUUID(),
  });
  assert.equal(replaced.ok, true, JSON.stringify(replaced.error));
  const newVersion = (await view()).space.nodes.find(node => node.id === file.id).content.asset.versionId;
  assert.notEqual(newVersion, file.content.asset.versionId);
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await expect(heroName(metadata.id)).toHaveText('replacement.jpg', { timeout: 15_000 });
  await expect(card(metadata.id).getByText('33 × 21 px', { exact: true })).toBeVisible();
  const revoke = await page.evaluate(input => window.forge.project.metadataLocation(input), {
    ...target, resultId: first.id, versionId: file.content.asset.versionId,
  });
  assert.equal(revoke.error.code, 'SOURCE_CHANGED');
  await card(metadata.id).press('Enter');
  await expect.poll(async () => (await status(target)).state).toBe('current');
  await expect(fields().getByRole('button', { name: 'Show EXIF location' })).toHaveCount(0);
  await expect(fields().locator('.metadata-properties').getByText('33 × 21 px', { exact: true })).toBeVisible();
  const second = (await status(target)).latest;
  const lineage = await page.evaluate(input => window.forge.project.metadataForensic(input), {
    ...target, resultId: second.id, versionId: newVersion,
  });
  assert.equal(lineage.ok, true, JSON.stringify(lineage.error));
  const versions = lineage.value.findings.find(item => item.code === 'forgeVersions').evidence.versions;
  assert.deepEqual(versions.map(item => item.versionId), [newVersion, file.content.asset.versionId]);
  const visualSelection = { ...target, resultId: second.id, versionId: newVersion, fileSha256: lineage.value.fileSha256 };
  const staleComparison = await page.evaluate(input => window.forge.project.metadataComparisonPreview(input), {
    ...visualSelection, fileSha256: '0'.repeat(64), side: { kind: 'current' },
  });
  assert.equal(staleComparison.error?.code, 'SOURCE_CHANGED');
  await fields().getByRole('button', { name: 'Forensic', exact: true }).click();
  const compareVersions = fields().getByRole('region', { name: 'Before and after comparison' });
  await compareVersions.getByRole('button', { name: 'Compare before and after' }).click();
  const comparisonViews = compareVersions.locator('.comparison-layer img');
  await expect(comparisonViews).toHaveCount(2, { timeout: 20_000 });
  assert.notEqual(await comparisonViews.nth(0).getAttribute('src'), await comparisonViews.nth(1).getAttribute('src'));
  await compareVersions.getByRole('button', { name: 'Opacity', exact: true }).click();
  await expect(compareVersions.locator('.comparison-stage')).toHaveAttribute('data-mode', 'opacity');
  await compareVersions.getByRole('button', { name: 'Close comparison' }).click();
  const staleForensic = await page.evaluate(input => window.forge.project.metadataForensic(input), {
    ...target, resultId: first.id, versionId: file.content.asset.versionId,
  });
  assert.equal(staleForensic.error.code, 'SOURCE_CHANGED');
  await expect.poll(async () => {
    const result = await page.evaluate(() => window.forge.project.logsPage({ before: null, query: 'component:metadata' }));
    assert(result.ok, JSON.stringify(result.error));
    const warning = result.value.rows.find(event => event.correlationId === staleForensic.error.correlationId);
    if (!warning) return undefined;
    assert.equal(warning.severity, 'warning');
    assert.equal(warning.error.code, 'SOURCE_CHANGED');
    assert.doesNotMatch(JSON.stringify(result.value), /forge-test-raw-identifier|example\.test|camera\.jpg/);
    return result.value.rows.map(event => event.summary);
  }).toEqual(expect.arrayContaining([
    'Metadata Inspection · Deep scan', 'Metadata Inspection · Forensic scan',
    'Metadata Inspection · Export inspection summary', 'Metadata Inspection · Export recovered resource',
  ]));
  assert.notEqual(second.source.revision, first.source.revision);
  assert.notEqual(second.resultDigest, first.resultDigest);
  const historical = await rows({ ...target, resultId: first.id, offset: 0, limit: 1 });
  assert.deepEqual(historical, firstRows);
  const history = await page.evaluate(input => window.forge.project.metadataHistory(input), target);
  assert.equal(history.value.length, 2);
  await back();

  await chromeCommand(page, 'New node', 'Gallery');
  await expect(page.getByText('3 objects · 1 links')).toBeVisible();
  await chromeCommand(page, 'New node', 'Metadata Inspection');
  await expect(page.getByText('4 objects · 1 links')).toBeVisible();
  const collection = await view();
  const gallery = collection.space.nodes.find(node => node.content.typeId === 'forge.gallery');
  const metadata2 = collection.space.nodes.find(node => node.content.typeId === 'forge.metadata' && node.id !== metadata.id);
  const target2 = { projectId: target.projectId, targetId: metadata2.id };
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await openSpaceNode(page, card(gallery.id));
  await choose([camera, damaged, ...tiles]);
  await page.getByRole('button', { name: 'Import media', exact: true }).click();
  await imported(26);
  await back();
  await connect(gallery.id + ':images', metadata2.id + ':files', 'Gallery · Visuals → Metadata Inspection · files');
  await expect(heroName(metadata2.id)).toHaveText('camera.jpg', { timeout: 30_000 });
  await expect(card(metadata2.id).getByText('26 files', { exact: true })).toBeVisible();
  await card(metadata2.id).press('Enter');
  await expect(controls()).toBeVisible();
  await expect.poll(async () => (await status(target2)).state, { timeout: 30_000 }).toBe('current');
  await expect(result().getByRole('heading', { name: '26 files' })).toBeVisible();
  const full = (await status(target2)).latest;
  assert.equal(full.itemCount, 26);
  assert.equal(full.collection.formats.PNG, 24);
  assert.equal(full.collection.duplicateCount, 0);
  assert.equal(full.collection.gpsCount, 1);
  await fields().getByRole('button', { name: 'Collection', exact: true }).click();
  await expect(result().getByRole('region', { name: 'Collection overview' })).toBeVisible();
  await fields().getByRole('button', { name: 'General', exact: true }).click();
  await result().getByRole('button', { name: 'damaged-exif.jpg', exact: true }).click();
  await expect(fields().getByText('Unreadable', { exact: true })).toBeVisible();
  await expect(fields().locator('.metadata-properties').getByText('64 × 36 px', { exact: true })).toBeVisible();
  const sidebar = result().getByRole('navigation', { name: 'Metadata files' });
  await expect(sidebar).toHaveCSS('scrollbar-width', 'none');
  await sidebar.evaluate(element => element.scrollTo({ top: element.scrollHeight }));
  await expect(result().getByRole('button', { name: 'Next files', exact: true })).toHaveCount(0);
  await expect(result().getByRole('button', { name: 'tile-24.png', exact: true })).toBeVisible();
  await result().getByRole('button', { name: 'tile-24.png', exact: true }).click();
  await expect(fields().locator('.metadata-properties').getByText('19 × 11 px', { exact: true })).toBeVisible();
  const crossCard = await page.evaluate(input => window.forge.project.metadataFiles(input), {
    ...target2, resultId: first.id, offset: 0, limit: 1,
  });
  assert.equal(crossCard.error.code, 'INVALID_INPUT');

  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: 'Metadata qualification' }).click();
  await expect(page.getByText('4 objects · 2 links')).toBeVisible();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await openSpaceNode(page, card(metadata2.id));
  await expect(controls()).toBeVisible();
  await expect.poll(async () => (await status(target2)).state, { timeout: 30_000 }).toBe('current');
  await expect(result().getByRole('heading', { name: '26 files' })).toBeVisible();
  await fields().getByRole('button', { name: 'Camera', exact: true }).click();
  await expect(fields().getByText('Forge Camera', { exact: true })).toBeVisible();
  await expect(fields().getByText('Latitude', { exact: true })).toHaveCount(0);
  assert.deepEqual((await status(target2)).latest, full);
  assert.deepEqual((await status(target)).latest, second);
  const resizeWindow = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await expect.poll(() => page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })))
      .toEqual({ width, height });
  };
  await resizeWindow(1440, 900);
  const filesList = result().getByRole('navigation', { name: 'Metadata files' });
  const inspector = result().getByRole('region', { name: 'Metadata inspector' });
  await expect(inspector).toHaveCSS('scrollbar-width', 'none');
  await expect(page.locator('.plain-content')).toHaveCSS('overflow-y', 'hidden');
  await expect(fields().getByText('Forge Camera', { exact: true })).toBeInViewport();
  const wideTable = await filesList.boundingBox();
  const wideFields = await fields().boundingBox();
  assert.ok(wideTable.width <= 220 && wideFields.x >= wideTable.x + wideTable.width, 'the inspector has a compact left sidebar');
  const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'), { readOnly: true });
  try {
    const saved = db.prepare("SELECT cast(result as text) AS result FROM analyses WHERE kind = 'metadata'").all();
    assert.equal(saved.length, 3);
    for (const { result } of saved) {
      for (const file of JSON.parse(result)) {
        assert.equal(Object.hasOwn(file.image ?? {}, 'latitude'), false);
        assert.equal(Object.hasOwn(file.image ?? {}, 'longitude'), false);
      }
      assert.doesNotMatch(result, /45\.5\b|-122\.75\b|GPSLatitude|GPSLongitude/);
    }
  } finally {
    db.close();
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const image = await app.evaluate(async ({ BrowserWindow }) => {
    const snapshot = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, {
      stayHidden: true, stayAwake: true,
    });
    return snapshot.toPNG().toString('base64');
  });
  assert.ok(image.length > 1000);
  await writeFile(path.join(run, 'metadata.png'), Buffer.from(image, 'base64'));
  await resizeWindow(760, 900);
  const narrowTable = await filesList.boundingBox();
  const narrowFields = await fields().boundingBox();
  assert.ok(narrowFields.x >= narrowTable.x + narrowTable.width, 'a small window keeps file selection on the left');
  await back();
  await resizeWindow(1440, 900);
  const liveFile = path.join(project, 'live.json');
  await writeFile(liveFile, '{"initial":1}');
  await chromeCommand(page, 'New node', 'Directory');
  await chromeCommand(page, 'New node', 'Metadata Inspection');
  const liveSpace = (await view()).space;
  const directory = liveSpace.nodes.find(node => node.content.typeId === 'forge.directory');
  const liveNode = liveSpace.nodes.find(node => node.content.typeId === 'forge.metadata' && ![metadata.id, metadata2.id].includes(node.id));
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await connect(directory.id + ':files', liveNode.id + ':files', 'Directory · files → Metadata Inspection · files');
  await openSpaceNode(page, card(liveNode.id));
  await expect(fields().locator('.metadata-hero-name')).toHaveText('live.json');
  await expect(result().getByRole('navigation', { name: 'Metadata files' })).toHaveCount(0);
  await fields().getByRole('button', { name: 'Data', exact: true }).click();
  await expect(fields().getByText('initial', { exact: true })).toBeVisible();
  await writeFile(liveFile, '{"updated":2,"extra":3}');
  await expect(fields().getByText('extra, updated', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(controls().getByRole('button', { name: /Calculate|Check source/ })).toHaveCount(0);
  await back();
  await expect(heroName(liveNode.id)).toHaveText('live.json');
  const onSpace = '{"changedOnSpace":123456789}';
  await writeFile(liveFile, onSpace);
  await expect(card(liveNode.id).locator('.metadata-hero-size')).toHaveText(onSpace.length + ' B', { timeout: 15_000 });

  const alternate = path.join(run, 'Alternate.txt');
  await writeFile(alternate, 'A different Metadata source.\n');
  await choose([alternate]);
  await page.getByRole('button', { name: 'Import files', exact: true }).click();
  await imported(1);
  const alternateNode = (await view()).space.nodes.find(node => node.content.asset?.name === 'Alternate.txt');
  await chromeCommand(page, 'View', 'Data Links…');
  const linksPanel = page.getByRole('region', { name: 'Data Links' });
  await linksPanel.getByRole('listitem').filter({ hasText: 'replacement.jpg · files → Metadata Inspection · files' })
    .getByRole('button', { name: 'Remove link', exact: true }).click();
  await expect(heroName(metadata.id)).toHaveCount(0);
  await linksPanel.getByRole('button', { name: 'Close links' }).click();
  await connect(alternateNode.id + ':file', metadata.id + ':files', 'Alternate.txt · files → Metadata Inspection · files');
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await expect(heroName(metadata.id)).toHaveText('Alternate.txt', { timeout: 15_000 });
  await expect(card(metadata.id).locator('.metadata-hero-media img')).toHaveCount(0);
  await expect(controls()).toHaveCount(0);

  await writeFile(path.join(project, 'sample.pdf'), previewPdf());
  await openSpaceNode(page, card(liveNode.id));
  const liveFiles = result().getByRole('navigation', { name: 'Metadata files' });
  await liveFiles.getByRole('button', { name: 'sample.pdf', exact: true }).click({ timeout: 20_000 });
  const pdfThumbnail = fields().getByRole('img', { name: 'First page preview', exact: true });
  await expect(pdfThumbnail).toBeVisible({ timeout: 15_000 });
  const pixel = await pdfThumbnail.evaluate(async image => {
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  });
  assert.ok(pixel[0] > 190 && pixel[1] < 70 && pixel[2] < 40 && pixel[3] === 255, 'PDF thumbnail renders first-page content');
  await liveFiles.getByRole('button', { name: 'live.json', exact: true }).click();
  await expect(fields().getByLabel('File contents preview')).toHaveText(onSpace);
  await expect(pdfThumbnail).toHaveCount(0);

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    platform: process.platform, fileToMetadata: true, galleryCount: full.itemCount, gallerySidebarScroll: true,
    allowedExifFields: ['Camera make', 'Camera model', 'EXIF orientation'], malformedExifIsolated: true,
    explicitGpsRevealAndHide: true, staleGpsReadDenied: true, noCoordinatesInResultPagesOrSqlite: true,
    exactFileVersions: [file.content.asset.versionId, newVersion],
    resultHistoryRetained: true, crossCardResultDenied: true, restartPreservedResults: true,
    compactSidebarInWideAndNarrowWindows: true, liveDirectoryRefresh: true, livePreviewOnSpace: true,
    pdfFirstPage: true, textThumbnail: true,
    algorithm: full.algorithm, resultDigest: full.resultDigest,
  }, null, 2) + '\n');
  console.log('Metadata Windows desktop PASS. Evidence: ' + run);
} catch (error) {
  console.error('Metadata Windows desktop failed. Evidence: ' + run, error);
  throw error;
} finally {
  await app.close();
}
