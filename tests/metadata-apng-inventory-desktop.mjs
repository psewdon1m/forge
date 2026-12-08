import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact installed or dev Core');

const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'inspector-apng-'));
const title = 'APNG frame inventory';
const project = path.join(run, title);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const join = (...parts) => Buffer.concat(parts.map(value => Buffer.isBuffer(value) ? value : Buffer.from(value)));
const marker = Buffer.from('89504e470d0a1a0a', 'hex');
const u32 = n => { const buffer = Buffer.alloc(4); buffer.writeUInt32BE(n); return buffer; };
const u16 = n => { const buffer = Buffer.alloc(2); buffer.writeUInt16BE(n); return buffer; };
const chunk = (type, data) => join(u32(data.length), type, data, u32(crc32(join(type, data))));
const header = (width, height, type = 6, depth = 8) =>
  chunk('IHDR', join(u32(width), u32(height), [depth, type, 0, 0, 0]));
const anim = (length, plays = 3) => chunk('acTL', join(u32(length), u32(plays)));
const frame = (sequence, width, height, x, y, numerator, denominator, dispose, blend) =>
  chunk('fcTL', join(...[sequence, width, height, x, y].map(u32), u16(numerator), u16(denominator), [dispose, blend]));
const payload = (sequence, data) => chunk('fdAT', join(u32(sequence), data));
const data = bytes => chunk('IDAT', bytes);
const image = (...chunks) => join(marker, ...chunks, chunk('IEND', Buffer.alloc(0)));
const rgba = (width, height, color) => Buffer.from(Array.from({ length: width * height }, () => color).flat());
const pixels = (width, height, color) => {
  const row = join([0], rgba(width, 1, color));
  return deflateSync(join(...Array.from({ length: height }, () => row)));
};

const background = [37, 117, 227, 255];
const colorOne = [213, 155, 65, 123];
const colorTwo = [42, 25, 110, 0];
const canvas = header(3, 2);
const defaultCompressed = pixels(3, 2, background);
const firstCompressed = pixels(2, 1, colorOne);
const secondCompressed = pixels(1, 2, colorTwo);
const first = frame(0, 2, 1, 1, 0, 17, 0, 2, 1);
const second = frame(4, 1, 2, 2, 0, 31, 240, 1, 0);
const splitData = [
  payload(1, firstCompressed.subarray(0, 4)),
  payload(2, Buffer.alloc(0)),
  payload(3, firstCompressed.subarray(4)),
];
const text = chunk('tEXt', Buffer.from('Comment\0PRIVATE_APNG_TEXT_CANARY'));
const goodPoster = image(canvas, anim(2), text, data(defaultCompressed), first, ...splitData, second, payload(5, secondCompressed));
const firstAsDefault = image(canvas, anim(2, 0), frame(0, 3, 2, 0, 0, 53, 1000, 0, 0),
  data(defaultCompressed.subarray(0, 5)), data(defaultCompressed.subarray(5)),
  frame(1, 2, 1, 0, 1, 65, 1000, 2, 1), payload(2, firstCompressed));

const indexedDefault = deflateSync(Buffer.from([0, 0, 1, 0, 0, 1, 1]));
const indexedFrame = deflateSync(Buffer.from([0, 1, 0]));
const palette = chunk('PLTE', Buffer.from([255, 10, 0, 0, 33, 255]));
const alpha = chunk('tRNS', Buffer.from([255, 49]));
const indexed = image(header(3, 2, 3), palette, alpha, anim(1), data(indexedDefault),
  frame(0, 2, 1, 0, 1, 14, 100, 0, 0), payload(1, indexedFrame));
const larger = [2048, 513];
const largeCompressed = deflateSync(Buffer.alloc((larger[0] * 4 + 1) * larger[1]));
const oversized = image(header(...larger), anim(1), frame(0, ...larger, 0, 0, 1, 1, 0, 0), data(largeCompressed));
const places = Array.from({ length: 65 }, (_, index) => [
  frame(index * 2, 2, 1, 0, 0, 1, 1, 0, 0), payload(index * 2 + 1, firstCompressed),
]).flat();
const badCrc = Buffer.from(goodPoster);
badCrc[badCrc.indexOf('fdAT') + 15] ^= 16;
const fixtures = {
  '01-poster.png': goodPoster,
  '02-first-as-default.png': firstAsDefault,
  '03-sequence-gap.png': image(canvas, anim(1), data(defaultCompressed), first, payload(2, firstCompressed)),
  '04-outside-frame.png': image(canvas, anim(1), data(defaultCompressed),
    frame(0, 2, 1, 2, 0, 17, 10, 0, 0), payload(1, firstCompressed)),
  '05-wrong-count.png': image(canvas, anim(2), data(defaultCompressed), first, ...splitData),
  '06-missing-data.png': image(canvas, anim(1), data(defaultCompressed), first),
  '07-late-control.png': image(canvas, data(defaultCompressed), anim(1), first, ...splitData),
  '08-wrong-image-order.png': image(canvas, anim(1), frame(0, 3, 2, 0, 0, 17, 100, 0, 0),
    data(defaultCompressed), payload(1, firstCompressed)),
  '09-bad-stream.png': image(canvas, anim(2), data(defaultCompressed),
    frame(0, 2, 1, 0, 0, 17, 100, 0, 0), payload(1, Buffer.from('invalid-zlib')),
    frame(2, 2, 1, 0, 1, 21, 100, 0, 0), payload(3, firstCompressed)),
  '10-unbounded-decode.png': oversized,
  '11-inventory-limit.png': image(canvas, anim(65), data(defaultCompressed), ...places),
  '12-bad-crc.png': badCrc,
  '13-static.png': image(canvas, data(defaultCompressed)),
  '14-indexed.png': indexed,
  '15-default-subrectangle.png': image(canvas, anim(1), first, data(defaultCompressed)),
  '16-control-missing.png': image(canvas, data(defaultCompressed), first, ...splitData),
  '17-invalid-ops.png': image(canvas, anim(1), data(defaultCompressed),
    frame(0, 2, 1, 0, 1, 17, 100, 3, 1), payload(1, firstCompressed)),
  '18-trailer.png': join(goodPoster, 'TRAILER-END'),
};

const referenceRoot = process.env.FORGE_TEST_APNG_INVENTORY_REFERENCE;
const reference = referenceRoot ? JSON.parse(await readFile(path.join(referenceRoot, 'expected.json'), 'utf8')).cases : [];
for (const row of reference) {
  fixtures[row.name] = await readFile(path.join(referenceRoot, row.name));
  assert.equal(sha(fixtures[row.name]), row.sha256, row.name);
}

function decodeArtifact(png) {
  assert.deepEqual(png.subarray(0, 8), marker);
  const chunks = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const content = png.subarray(offset + 8, offset + 8 + length);
    assert.equal(crc32(join(type, content)), png.readUInt32BE(offset + 8 + length), type);
    chunks.push({ type, content });
    offset += 12 + length;
  }
  const compressed = join(...chunks.filter(row => row.type === 'IDAT').map(row => row.content));
  const info = chunks[0].content;
  return { compressed, scanlines: inflateSync(compressed), size: [info.readUInt32BE(0), info.readUInt32BE(4)],
    type: info[9], chunks };
}

const layout = 'APNG frame layout', images = 'APNG image representations', envelope = 'PNG chunks';
const observation = (report, id, field) => report.structure.observations.find(row => row.file === id && row.property === field)?.value;
const status = (report, analyzer) => report.structure.coverage.find(row => row.analyzer === analyzer && row.file === 'root')?.status;
const issue = (report, reason) => report.structure.diagnostics.some(row => row.reason === reason);
const frames = report => (report.structure.resources ?? []).filter(row => row.kind === 'APNG frame');
const item = (report, name) => report.structure.artifacts.find(row => row.name === name);
const filename = index => 'apng-frame-' + index + '-rectangle.png';
const defaultName = 'apng-default-image.png';

process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'reader-not-installed.exe');
const core = new CoreClient(executable);
let app;
try {
  const request = async (kind, values = {}) => {
    const reply = await core.request({ kind, ...values });
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  await request('createIn', { parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  const initial = await request('view');
  let revision = initial.revision;
  const projectId = initial.space.projectId;
  const apply = async change => {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  };
  const portal = async (kind, x) => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  };
  const directory = await portal('directory', 0), targetId = await portal('metadata', 320), dataset = await portal('dataset', 640);
  const wire = (from, out, to, input) => apply({ kind: 'connect', id: randomUUID(), source: { nodeId: from, portId: out },
    target: { nodeId: to, portId: input } });
  await wire(directory, 'files', targetId, 'files');
  await wire(targetId, 'metadata', dataset, 'data');
  const { id: resultId } = await request('runMetadata', { request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const { files } = await request('metadataFiles', { targetId, resultId, offset: 0, limit: 100 });
  const select = name => {
    const file = files.find(row => row.asset.name === name);
    assert(file, name);
    return { targetId, resultId, versionId: file.asset.versionId };
  };

  const reports = {};
  for (const [name, bytes] of Object.entries(fixtures)) {
    const report = reports[name] = await request('metadataDeep', select(name));
    assert.equal(report.algorithm, 'forge.metadata.deep.v21');
    assert.equal(report.fileSha256, sha(bytes), name);
    const resources = report.structure.resources ?? [];
    assert(resources.every(node => node.offset >= 8 && node.offset + node.bytes <= bytes.length), name);
  }

  const poster = reports['01-poster.png'];
  assert.equal(status(poster, layout), 'complete', JSON.stringify(poster.structure.diagnostics));
  assert.equal(status(poster, images), 'complete', JSON.stringify(poster.structure.diagnostics));
  assert.equal(status(poster, 'APNG composed animation'), 'unsupported');
  assert.equal(observation(poster, 'root', 'Separate default image'), true);
  assert.equal(observation(poster, 'root', 'Verified frame count'), 2);
  assert.equal(observation(poster, 'root', 'Animation plays'), 3);
  const [one, two] = frames(poster);
  assert.deepEqual(observation(poster, one.id, 'Frame rectangle'), { x: 1, y: 0, size: [2, 1] });
  assert.deepEqual(observation(poster, one.id, 'Stored delay fraction'), [17, 0]);
  assert.deepEqual(observation(poster, one.id, 'Effective delay in seconds'), [17, 100]);
  assert.equal(observation(poster, one.id, 'Frame blend'), 'Alpha blend');
  assert.equal(observation(poster, one.id, 'Stored disposal method'), 2);
  assert.equal(observation(poster, one.id, 'Effective frame disposal'), 'Clear rectangle');
  const ranges = observation(poster, one.id, 'Compressed payload ranges');
  assert.equal(ranges.length, 3);
  assert.deepEqual(join(...ranges.map(({ offset, bytes }) => goodPoster.subarray(offset, offset + bytes))), firstCompressed);
  assert.deepEqual(observation(poster, two.id, 'Effective delay in seconds'), [31, 240]);
  const firstDefault = reports['02-first-as-default.png'];
  assert.equal(status(firstDefault, layout), 'complete');
  assert.equal(observation(firstDefault, 'root', 'Separate default image'), false);
  assert.equal(observation(firstDefault, frames(firstDefault)[0].id, 'Default image data'), true);
  assert.equal(observation(firstDefault, frames(firstDefault)[1].id, 'Effective frame disposal'), 'Restore previous canvas');
  assert(!item(firstDefault, defaultName));
  assert.equal(status(reports['13-static.png'], layout), undefined);

  for (const [name, layer, state, reason] of [
    ['03-sequence-gap.png', layout, 'malformed', 'apng_sequence_invalid'],
    ['04-outside-frame.png', layout, 'malformed', 'apng_geometry_invalid'],
    ['05-wrong-count.png', layout, 'malformed', 'apng_frame_count_invalid'],
    ['06-missing-data.png', layout, 'malformed', 'apng_frame_data_invalid'],
    ['07-late-control.png', layout, 'malformed', 'apng_control_invalid'],
    ['08-wrong-image-order.png', layout, 'malformed', 'apng_frame_data_invalid'],
    ['09-bad-stream.png', images, 'partial', 'apng_frame_decode_invalid'],
    ['10-unbounded-decode.png', images, 'limit', 'decoded_output_limit'],
    ['11-inventory-limit.png', layout, 'limit', null],
    ['12-bad-crc.png', layout, 'malformed', null],
    ['15-default-subrectangle.png', layout, 'malformed', 'apng_geometry_invalid'],
    ['16-control-missing.png', layout, 'malformed', 'apng_control_invalid'],
    ['17-invalid-ops.png', layout, 'malformed', 'apng_control_invalid'],
  ]) {
    assert.equal(status(reports[name], layer), state, JSON.stringify({ name, diagnostics: reports[name].structure.diagnostics }));
    if (reason) assert(issue(reports[name], reason), name);
  }
  assert.equal(status(reports['04-outside-frame.png'], envelope), 'complete');
  assert.equal(status(reports['09-bad-stream.png'], layout), 'complete');
  assert.equal(status(reports['18-trailer.png'], envelope), 'partial');
  assert.equal(status(reports['18-trailer.png'], layout), 'complete');
  assert(!item(reports['09-bad-stream.png'], filename(1)));
  assert(item(reports['09-bad-stream.png'], filename(2)));
  assert(!item(reports['12-bad-crc.png'], defaultName));

  async function extract(name, assetName) {
    const artifact = item(reports[name], assetName);
    assert.equal(artifact?.status, 'complete', name + ' · ' + assetName);
    const destination = path.join(run, name + '.' + assetName);
    await request('metadataExportArtifact', { ...select(name), artifactId: artifact.id, destination });
    const bytes = await readFile(destination);
    assert.equal(sha(bytes), artifact.sha256, name);
    assert(!bytes.includes(Buffer.from('PRIVATE_APNG_TEXT_CANARY')));
    return decodeArtifact(bytes);
  }
  for (const [name, asset, size, compressed] of [
    ['01-poster.png', defaultName, [3, 2], defaultCompressed],
    ['01-poster.png', filename(1), [2, 1], firstCompressed],
    ['01-poster.png', filename(2), [1, 2], secondCompressed],
    ['02-first-as-default.png', filename(1), [3, 2], defaultCompressed],
    ['04-outside-frame.png', defaultName, [3, 2], defaultCompressed],
  ]) {
    const result = await extract(name, asset);
    assert.deepEqual(result.size, size);
    assert.deepEqual(result.compressed, compressed);
  }
  const indexedArtifact = await extract('14-indexed.png', filename(1));
  assert.equal(indexedArtifact.type, 3);
  assert.deepEqual(indexedArtifact.chunks.map(row => row.type), ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);
  assert.deepEqual(indexedArtifact.scanlines, inflateSync(indexedFrame));

  for (const expected of reference) {
    const report = reports[expected.name];
    if (expected.referenceRejected) {
      assert.equal(status(report, layout), 'malformed', expected.name);
      continue;
    }
    if (expected.loaded.length === 1) {
      assert.equal(status(report, layout), undefined, expected.name);
      continue;
    }
    assert.equal(status(report, layout), 'complete', expected.name);
    assert.equal(status(report, images), 'complete', JSON.stringify({ name: expected.name, issues: report.structure.diagnostics }));
    assert.equal(observation(report, 'root', 'Separate default image'), expected.poster, expected.name);
    assert.equal(observation(report, 'root', 'Animation plays'), expected.loop, expected.name);
    const referenceFrames = expected.poster ? expected.loaded.slice(1) : expected.loaded;
    assert.equal(frames(report).length, referenceFrames.length);
    for (const [index, frame] of frames(report).entries()) {
      const [numerator, denominator] = observation(report, frame.id, 'Effective delay in seconds');
      assert.equal(1000 * numerator / denominator, referenceFrames[index].duration, expected.name);
      const png = await extract(expected.name, filename(index + 1));
      assert.deepEqual(png.size, observation(report, frame.id, 'Image dimensions'));
    }
    if (expected.poster) {
      assert.deepEqual((await extract(expected.name, defaultName)).size, expected.canvas);
    }
  }

  const staged = path.join(run, 'private.json'), stored = { ...select('04-outside-frame.png'), reportKind: 'deep' };
  await writeFile(staged, JSON.stringify(reports['04-outside-frame.png']));
  await request('metadataReport', { ...stored, staged });
  const publicReport = await request('metadataPublicReport', stored);
  const dataWorkbook = await request('datasetWorkbook', { nodeId: dataset });
  assert(publicReport.structureIssues.includes('apng_geometry_invalid'));
  assert(dataWorkbook.workbook.sheets.flatMap(sheet => sheet.rows).some(row => row.cells[3]?.startsWith?.('apng_geometry_invalid')));
  for (const output of [publicReport, dataWorkbook]) {
    for (const secret of [defaultName, 'PRIVATE_APNG_TEXT_CANARY', item(poster, defaultName).sha256]) {
      assert(!JSON.stringify(output).includes(secret), secret);
    }
  }
  for (const [name, bytes] of Object.entries(fixtures)) assert.deepEqual(await readFile(path.join(project, name)), bytes, name);
  const stated = path.join(project, '18-trailer.png');
  const clock = await stat(stated);
  const altered = Buffer.from(fixtures['18-trailer.png']);
  altered[altered.length - 1] ^= 1;
  await writeFile(stated, altered);
  await utimes(stated, clock.atime, clock.mtime);
  const target = path.join(run, 'must-not-export.png');
  const blocked = await core.request({ kind: 'metadataExportArtifact', ...select('18-trailer.png'),
    artifactId: item(reports['18-trailer.png'], defaultName).id, destination: target });
  assert.equal(blocked.error?.code, 'SOURCE_CHANGED');
  await assert.rejects(readFile(target), { code: 'ENOENT' });
  await writeFile(path.join(run, 'core-observations.json'), JSON.stringify({ reports, publicReport }, null, 2));
  await core.close();

  app = await _electron.launch({
    executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    },
  });
  const page = await app.firstWindow();
  const win = await app.browserWindow(page);
  await win.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await win.dispose();
  const output = path.join(run, 'desktop-rectangle.png');
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.project] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.output });
  }, { project, output });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  await expect.poll(async () => {
    const reply = await page.evaluate(input => window.forge.project.metadataStatus(input), { projectId, targetId });
    return reply.ok && reply.value.state === 'current' && reply.value.latest?.itemCount;
  }, { timeout: 65_000 }).toBe(files.length);
  await page.locator('.react-flow__node[data-id="' + targetId + '"]').dblclick();
  const fields = page.getByRole('region', { name: 'Selected file fields' });
  await page.getByRole('button', { name: '01-poster.png', exact: true }).click();
  await fields.getByRole('button', { name: 'Structure', exact: true }).click();
  const tree = fields.getByRole('region', { name: 'Structure resources' });
  await tree.getByRole('button', { name: 'Frame 1', exact: true }).click({ timeout: 65_000 });
  const observations = fields.getByRole('table', { name: 'Structure observations' });
  await expect(observations.getByRole('row', { name: /Frame blend/ })).toContainText('Alpha blend');
  await expect(observations.getByRole('row', { name: /Effective frame disposal/ })).toContainText('Clear rectangle');
  await fields.getByRole('button', { name: 'Embedded assets', exact: true }).click();
  await fields.getByRole('button', { name: filename(1), exact: true }).click();
  await fields.getByRole('button', { name: 'Export embedded asset', exact: true }).click();
  await expect(fields.getByText('Embedded asset exported.', { exact: true })).toBeVisible();
  assert.deepEqual(decodeArtifact(await readFile(output)).scanlines, join([0], rgba(2, 1, colorOne)));
  await page.getByRole('button', { name: '04-outside-frame.png', exact: true }).click();
  await fields.getByRole('button', { name: 'Coverage', exact: true }).click();
  await expect(fields.getByText('File · PNG chunks · Complete', { exact: true })).toBeVisible({ timeout: 65_000 });
  await expect(fields.getByText('File · APNG frame layout · Invalid or damaged', { exact: true })).toBeVisible();

  const evidence = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: sha(await readFile(executable)),
    synthetic: Object.keys(fixtures).length - reference.length, reference: reference.length,
    exactCompressedPayloads: true, independentlyDecodedRectangle: true, staleExportBlocked: true,
    publicStructureIssueOnly: true, desktopExport: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} catch (error) {
  if (app) {
    const page = await app.firstWindow();
    await writeFile(path.join(run, 'desktop-state.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  }
  console.error('APNG evidence: ' + run);
  throw error;
} finally {
  core.close();
  await app?.close();
}
