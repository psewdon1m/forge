import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { bundledExifTool } from '../apps/desktop/bundled-metadata.mjs';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'inspector-protected-'));
const title = 'Inspector protected metadata';
const project = path.join(run, title);
const source = path.join(project, 'fixture.jpg');
const summaryPath = path.join(run, 'public-summary.json');
const privatePath = String.raw`C:\Users\ForgePathCanary\media\original.jpg`;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ffmpeg = slot ? path.join(slot, 'resources', 'bin', 'metadata-tools', 'ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
const exiftool = slot ? await bundledExifTool(path.join(slot, 'resources'), path.join(run, 'Tools')) : process.env.FORGE_METADATA_EXIFTOOL;
assert(executable && ffmpeg && exiftool, 'Select the exact Windows candidate or dev Core with FFmpeg and ExifTool');
process.env.FORGE_METADATA_EXIFTOOL = exiftool;
const core = new CoreClient(executable);
let app;
const selected = input => {
  const { projectId: _, ...ids } = input;
  return ids;
};
const assertNoPrivateValues = output =>
  assert.doesNotMatch(JSON.stringify(output), /ForgePathCanary|GPSLatitude|GPSLongitude|45[.]5|-122[.]75/u);
const launch = (program, args) => execFileSync(nativeToolPath(program), args, { windowsHide: true, timeout: 30_000 });
async function request(kind, fields = {}) {
  const reply = await core.request({ kind, ...fields });
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}

try {
  await request('createIn', { parent: run, title });
  launch(ffmpeg, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=blue:size=32x24',
    '-frames:v', '1', '-c:v', 'mjpeg', '-threads', '1', source]);
  launch(exiftool, ['-config', '', '-overwrite_original', '-EXIF:GPSLatitude=45.5', '-EXIF:GPSLatitudeRef=N',
    '-EXIF:GPSLongitude=122.75', '-EXIF:GPSLongitudeRef=W',
    '-EXIF:ImageDescription=' + privatePath, '-XMP-dc:Description=' + privatePath,
    '-XMP-dc:Subject=Visible sample', '-XMP-dc:Subject+=' + privatePath, source]);
  const fixture = await readFile(source);
  const initial = await request('view');
  const projectId = initial.space.projectId;
  let revision = initial.revision;
  const apply = async change => {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  };
  async function portal(type, x) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: type, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  }
  const directory = await portal('directory', 20), targetId = await portal('metadata', 320);
  const dataset = await portal('dataset', 620);
  const wire = (nodeId, portId, targetId, input) =>
    apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: targetId, portId: input } });
  await wire(directory, 'files', targetId, 'files');
  await wire(targetId, 'metadata', dataset, 'data');

  const first = await request('runMetadata', { request: { targetId, operationId: randomUUID(), baseRevision: revision } });
  const { files: [file] } = await request('metadataFiles', { targetId, resultId: first.id, offset: 0, limit: 1 });
  assertNoPrivateValues(file.inspection.fields);
  const field = file.inspection.fields.find(item => item.sourceTag?.startsWith('XMP-dc:') && item.label === 'Description');
  assert.equal(field?.protection, 'source_embedded_path');
  assert.equal(field.value, 'Private path present');
  assert.equal(file.image.locationAvailable, true);
  const direct = { targetId, resultId: first.id, versionId: file.asset.versionId };
  const deep = await request('metadataDeep', direct);
  assert.equal(deep.fileSha256, sha(fixture));
  assertNoPrivateValues(deep);
  assert(deep.structure.observations.some(item => item.evidence.protection === 'source_embedded_path' &&
    item.evidence.sourceClass === 'source_bytes' && /Description/.test(item.evidence.key)));
  const extractor = deep.extractors.find(item => item.tool === 'ExifTool');
  const pathTag = extractor.protectedPathTags.find(key => key.startsWith('XMP-dc:') && key.endsWith(':Description'));
  const subject = extractor.protectedPathTags.find(key => key.startsWith('XMP-dc:') && key.endsWith(':Subject'));
  assert(pathTag && subject, JSON.stringify(extractor.protectedPathTags));
  assert.deepEqual(extractor.tags[subject], ['Visible sample', 'Private path present']);
  const reveal = { ...direct, fileSha256: deep.fileSha256, reader: 'ExifTool', key: pathTag };
  assert.equal(await request('metadataProtectedTag', reveal), privatePath);
  const stale = await core.request({ kind: 'metadataProtectedTag', ...reveal, fileSha256: '0'.repeat(64) });
  assert.equal(stale.error?.code, 'SOURCE_CHANGED');
  assert.equal(await request('metadataProtectedTag', { ...reveal, key: 'SourceFile' }), null);
  assert.deepEqual(await request('metadataLocation', direct), { latitude: 45.5, longitude: -122.75 });
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron,
    args: slot ? [] : [root], env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const browser = await app.browserWindow(page);
  await browser.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await browser.dispose();
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.project] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: files.summaryPath });
  }, { project, summaryPath });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  const value = async (method, input) => {
    const response = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.equal(response.ok, true, JSON.stringify(response.error));
    return response.value;
  };
  let latest;
  await expect.poll(async () => {
    const status = await value('metadataStatus', { projectId, targetId });
    latest = status.state === 'current' ? status.latest : undefined;
    return latest?.itemCount;
  }, { timeout: 45_000 }).toBe(1);
  const selection = { projectId, ...direct, resultId: latest.id };
  await expect.poll(async () => (await value('metadataAutoStatus', selection))?.finished, { timeout: 90_000 }).toBe(true);
  assertNoPrivateValues(await value('metadataReport', { ...selection, reportKind: 'deep' }));
  const data = await value('datasetWorkbook', { projectId, nodeId: dataset });
  assertNoPrivateValues(data);
  const rows = data.workbook.sheets.flatMap(sheet => sheet.rows).map(row => row.cells);
  for (const [group, label] of [['General', 'Location metadata'], ['Deep', 'Embedded path']]) {
    assert(rows.some(row => row[1] === group && row[2] === label && row[3] === 'Present'), label);
  }
  await openSpaceNode(page, page.locator('.react-flow__node[data-id="' + targetId + '"]'));
  const inspector = page.getByRole('region', { name: 'Selected file fields' });
  await expect(inspector.getByText('45.500000°', { exact: true })).toHaveCount(0);
  await inspector.getByRole('button', { name: 'Show EXIF location', exact: true }).click();
  await expect(inspector.getByText('45.500000°', { exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: 'Hide EXIF location', exact: true }).click();
  await expect(inspector.getByText('45.500000°', { exact: true })).toHaveCount(0);
  for (const view of ['Document', 'Structure']) {
    await inspector.getByRole('button', { name: view, exact: true }).click();
    await expect(inspector.getByText('Private path present', { exact: true }).first()).toBeVisible();
    assert.doesNotMatch(await inspector.textContent(), /ForgePathCanary/u);
  }
  await inspector.getByRole('button', { name: 'Privacy Risks', exact: true }).click();
  await expect(inspector.getByText('Embedded filesystem path', { exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: 'Raw tags', exact: true }).click();
  const raw = inspector.getByRole('region', { name: 'Raw metadata' });
  const protectedTags = raw.getByRole('region', { name: 'Protected filesystem paths' });
  await expect(protectedTags.getByText(/Reveal them only in a private view/)).toBeVisible();
  assert.doesNotMatch(await raw.textContent(), /ForgePathCanary/u);
  await protectedTags.getByRole('button', { name: 'Reveal private path for ' + pathTag, exact: true }).click();
  await expect(protectedTags.getByText(privatePath, { exact: true })).toBeVisible();
  await protectedTags.getByRole('button', { name: 'Hide private path for ' + pathTag, exact: true }).click();
  await expect(protectedTags.getByText(privatePath, { exact: true })).toHaveCount(0);
  await raw.getByRole('button', { name: 'Export inspection summary' }).click();
  await expect(raw.getByRole('status')).toHaveText('Inspection summary exported.');
  const projection = JSON.parse(await readFile(summaryPath, 'utf8'));
  assertNoPrivateValues(projection);
  assert.equal(projection.embeddedPathObserved, true);
  assert.deepEqual(await readFile(source), fixture);
  await app.close();
  app = undefined;

  const again = new CoreClient(executable);
  try {
    assert.equal((await again.request({ kind: 'open', directory: project })).ok, true);
    await appendFile(source, Buffer.from([1]));
    const revoked = await again.request({ kind: 'metadataProtectedTag', ...selected(selection),
      reader: 'ExifTool', key: pathTag, fileSha256: deep.fileSha256 });
    assert.equal(revoked.error?.code, 'SOURCE_CHANGED');
  } finally {
    again.close();
  }
  const evidence = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: sha(await readFile(executable)),
    sourceSha256: sha(fixture), protectedField: field, protectedPathTags: extractor.protectedPathTags,
    publicPathsAndGpsExcluded: true, privateRevealAndHide: true, revealBoundToHashAndVersion: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
} finally {
  core.close();
  await app?.close();
}
