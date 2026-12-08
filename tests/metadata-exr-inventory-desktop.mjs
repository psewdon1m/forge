import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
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
const run = await mkdtemp(path.join(qualification, 'inspector-exr-'));
const title = 'OpenEXR inventory';
const project = path.join(run, title);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const join = (...values) => Buffer.concat(values.map(value => Buffer.isBuffer(value) ? value : Buffer.from(value)));
const i32 = value => { const bytes = Buffer.alloc(4); bytes.writeInt32LE(value); return bytes; };
const u64 = value => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(value)); return bytes; };
const cstr = value => join(value, [0]);
const attr = (name, type, ...values) => {
  const data = join(...values);
  return join(cstr(name), cstr(type), i32(data.length), data);
};
const channel = (name, type) => join(cstr(name), i32(type), [0, 0, 0, 0], i32(1), i32(1));
const windowAttr = (attrName, window) => attr(attrName, 'box2i', ...window.map(i32));
const stringVector = names => join(...names.map(name => join(i32(Buffer.byteLength(name)), name)));
const previewPixels = Buffer.from([255, 0, 0, 255, 0, 255, 0, 191, 0, 0, 255, 127, 2, 3, 4, 0]);
const preview = attr('preview', 'preview', i32(2), i32(2), previewPixels);
const privateName = 'https://localhost/PRIVATE_EXR_PART_NAME';
const scanline = (y, data) => join(i32(y), i32(data.length), data);
const deepData = (pixels, samples) => join(u64(pixels.length), u64(samples.length), u64(samples.length), pixels, samples);

function part({ name, type, count, view, views, window = [0, 0, 1, 1], channels, previewAttr, tiles, lineOrder = 0 }) {
  return join(
    attr('channels', 'chlist', ...channels, [0]), attr('compression', 'compression', [0]),
    windowAttr('dataWindow', window), windowAttr('displayWindow', window), attr('lineOrder', 'lineOrder', [lineOrder]),
    attr('pixelAspectRatio', 'float', i32(0x3f800000)), attr('screenWindowCenter', 'v2f', Buffer.alloc(8)),
    attr('screenWindowWidth', 'float', i32(0x3f800000)),
    ...(name ? [attr('name', 'string', name)] : []),
    ...(type ? [attr('type', 'string', type)] : []),
    ...(type?.startsWith('deep') ? [attr('version', 'int', i32(1))] : []),
    ...(count === undefined ? [] : [attr('chunkCount', 'int', i32(count))]),
    ...(view ? [attr('view', 'string', view)] : []),
    ...(views ? [attr('multiView', 'stringvector', stringVector(views))] : []),
    ...(tiles ? [attr('tiles', 'tiledesc', i32(tiles[0]), i32(tiles[1]), [tiles[2]])] : []),
    ...(previewAttr ? [previewAttr] : []),
    [0],
  );
}

function exr(flags, headers, chunks, order = chunks.map((_, index) => index)) {
  const header = join([0x76, 0x2f, 0x31, 0x01], i32(flags | 2), ...headers, ...(flags & 0x1000 ? [[0]] : []));
  const tableStart = header.length;
  let offset = tableStart + 8 * chunks.length;
  const offsets = [];
  for (const index of order) {
    offsets[index] = offset;
    offset += chunks[index].length;
  }
  return { bytes: join(header, ...offsets.map(u64), ...order.map(index => chunks[index])), tableStart, offsets };
}

const beautyOptions = { name: privateName, type: 'scanlineimage', count: 2, views: ['left', 'right'], view: 'left', lineOrder: 1,
  channels: [channel('beauty.G', 1), channel('beauty.R', 1)], previewAttr: preview };
const technical = part({ name: 'technical', type: 'deepscanline', count: 2, view: 'right', lineOrder: 1,
  channels: [channel('technical.Z', 2)] });
const multiChunks = [
  join(i32(0), scanline(0, Buffer.alloc(8, 5))), join(i32(0), scanline(1, Buffer.alloc(8, 6))),
  join(i32(1), i32(0), deepData(join(i32(1), i32(2)), Buffer.alloc(8, 14))),
  join(i32(1), i32(1), deepData(join(i32(0), i32(0)), Buffer.alloc(0))),
];
const multi = exr(0x1800, [part(beautyOptions), technical], multiChunks, [3, 1, 0, 2]);

const single = exr(0, [part({ views: ['left', 'right'], window: [-2, -1, -1, 0], lineOrder: 1,
  channels: [channel('R', 1), channel('beauty.right.R', 1), channel('technical.Z', 2)], previewAttr: preview })],
  [scanline(-1, Buffer.alloc(16, 10)), scanline(0, Buffer.alloc(16, 11))], [1, 0]);
const tileRecords = [[0, 0, 0, 0, 8], [1, 0, 0, 0, 4], [0, 1, 0, 0, 4], [1, 1, 0, 0, 2],
  [0, 0, 1, 1, 8], [0, 0, 2, 2, 2]];
const mip = exr(0x200, [part({ window: [0, 0, 2, 2], channels: [channel('R', 1)], tiles: [2, 2, 0x11] })],
  tileRecords.map(([x, y, lx, ly, size]) => join(...[x, y, lx, ly, size].map(i32), Buffer.alloc(size, 8))));
const ripRecords = [[0, 0, 0, 0, 8], [1, 0, 0, 0, 4], [0, 0, 1, 0, 4],
  [0, 0, 0, 1, 4], [1, 0, 0, 1, 2], [0, 0, 1, 1, 2]];
const rip = exr(0x200, [part({ window: [0, 0, 2, 1], channels: [channel('R', 1)], tiles: [2, 2, 2] })],
  ripRecords.map(([x, y, lx, ly, size]) => join(...[x, y, lx, ly, size].map(i32), Buffer.alloc(size, 8))));
const deepTile = exr(0x800, [part({ name: 'deep', type: 'deeptile', count: 1, channels: [channel('Z', 2)], tiles: [2, 2, 0] })],
  [join(i32(0), i32(0), i32(0), i32(0), deepData(join(i32(0), i32(0), i32(0), i32(1)), Buffer.alloc(4, 7)))]);
const variant = (bytes, change) => {
  const result = Buffer.from(bytes);
  change(result);
  return result;
};
const trailer = Buffer.from('UNPARSED_TRAILER');
const fixtures = {
  '01-multi.exr': multi.bytes,
  '02-single-views.exr': single.bytes,
  '03-mip-tiled.exr': mip.bytes,
  '04-deep-tiled.exr': deepTile.bytes,
  '05-header-only.exr': multi.bytes.subarray(0, multi.tableStart),
  '06-overlap.exr': variant(multi.bytes, bytes => bytes.writeBigUInt64LE(BigInt(multi.offsets[0]), multi.tableStart + 8)),
  '07-owner.exr': variant(multi.bytes, bytes => bytes.writeInt32LE(0, multi.offsets[3])),
  '08-coordinate.exr': variant(single.bytes, bytes => bytes.writeInt32LE(2, single.offsets[0])),
  '09-inner-offset.exr': variant(single.bytes, bytes => bytes.writeBigUInt64LE(8n, single.tableStart)),
  '10-bad-count.exr': exr(0x1800, [part({ ...beautyOptions, count: 5 }), technical], multiChunks).bytes,
  '11-cut-payload.exr': multi.bytes.subarray(0, -2),
  '12-bad-preview.exr': exr(0x1800, [part({ ...beautyOptions,
    previewAttr: attr('preview', 'preview', i32(4), i32(2), previewPixels) }), technical], multiChunks).bytes,
  '13-preview-limit.exr': exr(0x1800, [part({ ...beautyOptions,
    previewAttr: attr('preview', 'preview', i32(2048), i32(513), Buffer.alloc(2048 * 513 * 4)) }), technical], multiChunks).bytes,
  '14-channel-error.exr': exr(0, [part({ channels: [channel('R', 1), channel('R', 2)] })], []).bytes,
  '15-chunk-limit.exr': exr(0, [part({ window: [0, 0, 1, 32768], channels: [channel('R', 1)] })], []).bytes,
  '16-profile-error.exr': variant(single.bytes, bytes => bytes.writeInt32LE(0x2002, 4)),
  '17-with-trailer.exr': join(single.bytes, trailer),
  '18-rip-tiled.exr': rip.bytes,
};
const referenceRoot = process.env.FORGE_TEST_EXR_INVENTORY_REFERENCE;
const reference = referenceRoot ? JSON.parse(await readFile(path.join(referenceRoot, 'expected.json'), 'utf8')) : [];
for (const row of reference) {
  fixtures[row.name] = await readFile(path.join(referenceRoot, row.name));
  assert.equal(sha(fixtures[row.name]), row.sha256, row.name);
}

function rgbaFromPng(png) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 2);
  assert.equal(png.readUInt32BE(20), 2);
  assert.deepEqual([...png.subarray(24, 29)], [8, 6, 0, 0, 0]);
  const compressed = [];
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
      compressed.push(png.subarray(offset + 8, offset + 8 + size));
    }
    offset += 12 + size;
  }
  const encoded = inflateSync(join(...compressed));
  assert.equal(encoded.length, 18);
  const pixels = Buffer.alloc(16);
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 8; col++) {
      const left = col < 4 ? 0 : pixels[row * 8 + col - 4];
      const above = row === 0 ? 0 : pixels[col];
      const diagonal = row === 0 || col < 4 ? 0 : pixels[col - 4];
      const estimate = left + above - diagonal;
      const da = Math.abs(estimate - left), db = Math.abs(estimate - above), dc = Math.abs(estimate - diagonal);
      const paeth = da <= db && da <= dc ? left : db <= dc ? above : diagonal;
      const predictor = [0, left, above, Math.floor((left + above) / 2), paeth][encoded[row * 9]];
      assert(predictor !== undefined, 'PNG row filter');
      pixels[row * 8 + col] = encoded[row * 9 + col + 1] + predictor;
    }
  }
  return pixels;
}

const heads = 'OpenEXR headers', chunks = 'OpenEXR chunk layout';
const information = (report, id, property) => report.structure.observations.find(row =>
  row.file === id && row.property === property)?.value;
const resources = (report, kind) => report.structure.resources?.filter(row => row.kind === 'OpenEXR ' + kind) ?? [];
const status = (report, analyzer) => report.structure.coverage.find(row => row.analyzer === analyzer && row.file === 'root')?.status;
const diagnostic = (report, reason) => report.structure.diagnostics.some(row => row.reason === reason);
const relations = (report, kind, role) => report.structure.relationships.filter(edge => edge.kind === kind && edge.role === role);

process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'reader-not-installed.exe');
const core = new CoreClient(executable);
let app;
try {
  const request = async (kind, rest = {}) => {
    const reply = await core.request({ kind, ...rest });
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  await request('createIn', { parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  const initial = await request('view');
  const projectId = initial.space.projectId;
  let revision = initial.revision;
  async function apply(change) {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  }
  async function portal(kind, x) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  }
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
    assert.equal(status(report, 'OpenEXR pixel decoding'), 'unsupported', name);
    assert(!JSON.stringify(report).includes('PRIVATE_EXR_PART_NAME'), name);
    for (const node of report.structure.resources ?? []) {
      assert(node.offset >= 0 && node.offset + node.bytes <= bytes.length, name);
    }
  }

  for (const [name, count] of [['01-multi.exr', 4], ['02-single-views.exr', 2],
    ['03-mip-tiled.exr', 6], ['04-deep-tiled.exr', 1], ['17-with-trailer.exr', 2], ['18-rip-tiled.exr', 6]]) {
    const report = reports[name];
    assert.equal(status(report, heads), 'complete', name);
    assert.equal(status(report, chunks), 'complete', JSON.stringify({ name, issues: report.structure.diagnostics }));
    assert.equal(information(report, 'root', 'Checked chunk entries'), count);
    assert.equal(information(report, 'root', 'Bytes outside the declared chunk ranges'),
      name === '17-with-trailer.exr' ? trailer.length : 0);
  }

  const clean = reports['01-multi.exr'];
  assert.equal(resources(clean, 'part').length, 2);
  assert.equal(resources(clean, 'layer').length, 2);
  assert.equal(resources(clean, 'channel').length, 3);
  assert.equal(resources(clean, 'view').length, 2);
  assert.equal(resources(clean, 'preview').length, 1);
  assert.equal(relations(clean, 'references', 'Part view').length, 2);
  assert.equal(relations(clean, 'references', 'Declared view').length, 2);
  assert.equal(relations(clean, 'references', 'Channel view').length, 3);
  assert.equal(information(clean, 'root', 'Part 1 · channels')[0].sampleType, 'HALF');
  assert.equal(information(clean, resources(clean, 'part')[0].id, 'Name'), 'Private URL present');
  const views = reports['02-single-views.exr'];
  assert.deepEqual(relations(views, 'references', 'Channel view').map(({ from, to }) => [
    information(views, from, 'Channel').name, information(views, to, 'View name'),
  ]), [['R', 'left'], ['beauty.right.R', 'right']]);
  assert.equal(resources(views, 'layer').length, 2);

  for (const [name, analyzer, coverage, reason] of [
    ['05-header-only.exr', chunks, 'malformed', 'exr_chunk_table_invalid'],
    ['06-overlap.exr', chunks, 'malformed', 'exr_chunk_overlap'],
    ['07-owner.exr', chunks, 'malformed', 'exr_chunk_part_invalid'],
    ['08-coordinate.exr', chunks, 'malformed', 'exr_chunk_coordinates_invalid'],
    ['09-inner-offset.exr', chunks, 'malformed', 'exr_chunk_range_invalid'],
    ['10-bad-count.exr', chunks, 'malformed', 'exr_chunk_count_invalid'],
    ['11-cut-payload.exr', chunks, 'malformed', 'exr_chunk_range_invalid'],
    ['12-bad-preview.exr', 'OpenEXR embedded previews', 'malformed', 'exr_preview_invalid'],
    ['13-preview-limit.exr', 'OpenEXR embedded previews', 'limit', 'member_byte_limit'],
    ['14-channel-error.exr', heads, 'malformed', 'exr_channel_list_invalid'],
    ['15-chunk-limit.exr', chunks, 'limit', 'exr_inventory_limit'],
    ['16-profile-error.exr', heads, 'unsupported', 'exr_profile_unsupported'],
  ]) {
    assert.equal(status(reports[name], analyzer), coverage, JSON.stringify({ name, issues: reports[name].structure.diagnostics }));
    assert(diagnostic(reports[name], reason), name + ' ' + reason);
  }
  assert.equal(status(reports['05-header-only.exr'], heads), 'complete');
  for (const name of ['12-bad-preview.exr', '13-preview-limit.exr']) {
    assert.equal(status(reports[name], chunks), 'complete', name);
    assert.equal(reports[name].structure.artifacts.length, 0, name);
  }

  const exportPreview = async (name, expectedDigest) => {
    const report = reports[name];
    const item = report.structure.artifacts.find(row => row.name === 'exr-part-1-preview.png');
    assert.equal(item?.status, 'complete', name);
    assert.equal(information(report, resources(report, 'preview')[0].id, 'Stored RGBA SHA-256'), expectedDigest);
    const destination = path.join(run, name + '.png');
    await request('metadataExportArtifact', { ...select(name), artifactId: item.id, destination });
    const png = await readFile(destination);
    assert.equal(sha(png), item.sha256);
    assert.equal(sha(rgbaFromPng(png)), expectedDigest);
  };
  await exportPreview('01-multi.exr', sha(previewPixels));
  await exportPreview('05-header-only.exr', sha(previewPixels));
  for (const row of reference) {
    const report = reports[row.name];
    assert.equal(status(report, heads), 'complete', row.name);
    assert.equal(status(report, chunks), 'complete', JSON.stringify({ name: row.name, issues: report.structure.diagnostics }));
    assert.deepEqual(resources(report, 'part').map((_, index) => {
      return information(report, 'root', 'Part ' + (index + 1) + ' · channels').map(row => [row.name, row.sampleType]);
    }), row.parts, row.name);
    assert.equal(information(report, 'root', 'Checked chunk entries'), row.chunkCount);
    if (row.preview) await exportPreview(row.name, row.preview);
  }

  const staged = path.join(run, 'private-report.json');
  const stored = { ...select('05-header-only.exr'), reportKind: 'deep' };
  await writeFile(staged, JSON.stringify(reports['05-header-only.exr']));
  await request('metadataReport', { ...stored, staged });
  const publicReport = await request('metadataPublicReport', stored);
  const data = await request('datasetWorkbook', { nodeId: dataset });
  assert(publicReport.structureIssues.includes('exr_chunk_table_invalid'));
  assert(data.workbook.sheets.flatMap(sheet => sheet.rows).some(row => row.cells[3]?.startsWith?.('exr_chunk_table_invalid')));
  for (const output of [publicReport, data]) {
    for (const value of [privateName, 'technical.Z', 'exr-part-1-preview.png', sha(previewPixels)]) {
      assert(!JSON.stringify(output).includes(value), value);
    }
  }
  for (const [name, bytes] of Object.entries(fixtures)) assert.deepEqual(await readFile(path.join(project, name)), bytes, name);
  const staleName = '17-with-trailer.exr';
  const source = path.join(project, staleName);
  const times = await stat(source);
  await writeFile(source, variant(fixtures[staleName], bytes => { bytes[bytes.length - 1] ^= 1; }));
  await utimes(source, times.atime, times.mtime);
  const stale = reports[staleName].structure.artifacts[0];
  const refused = path.join(run, 'refused.png');
  const blocked = await core.request({ kind: 'metadataExportArtifact', ...select(staleName), artifactId: stale.id, destination: refused });
  assert.equal(blocked.error?.code, 'SOURCE_CHANGED');
  await assert.rejects(readFile(refused), { code: 'ENOENT' });

  await writeFile(path.join(run, 'core-observations.json'), JSON.stringify({ publicReport, reports }, null, 2));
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
  const uiExport = path.join(run, 'desktop-export.png');
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.project] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.uiExport });
  }, { project, uiExport });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  await expect.poll(async () => {
    const result = await page.evaluate(input => window.forge.project.metadataStatus(input), { projectId, targetId });
    return result.ok && result.value.state === 'current' && result.value.latest?.itemCount;
  }, { timeout: 65_000 }).toBe(files.length);
  await page.locator('.react-flow__node[data-id="' + targetId + '"]').dblclick();
  const fields = page.getByRole('region', { name: 'Selected file fields' });
  await page.getByRole('button', { name: '01-multi.exr', exact: true }).click();
  await fields.getByRole('button', { name: 'Structure', exact: true }).click();
  const tree = fields.getByRole('region', { name: 'Structure resources' });
  await tree.getByRole('button', { name: 'Part 1', exact: true }).click({ timeout: 65_000 });
  const edges = fields.getByRole('list', { name: 'Resource references' });
  await expect(edges.getByText('Part view ·', { exact: false })).toBeVisible();
  await tree.getByRole('button', { name: 'Embedded preview', exact: true }).click();
  await expect(edges.getByRole('button', { name: 'exr-part-1-preview.png', exact: true })).toBeVisible();
  await fields.getByRole('button', { name: 'Embedded assets', exact: true }).click();
  await fields.getByRole('button', { name: 'exr-part-1-preview.png', exact: true }).click();
  await fields.getByRole('button', { name: 'Export embedded asset', exact: true }).click();
  await expect(fields.getByText('Embedded asset exported.', { exact: true })).toBeVisible();
  assert.deepEqual(rgbaFromPng(await readFile(uiExport)), previewPixels);
  await page.getByRole('button', { name: '05-header-only.exr', exact: true }).click();
  await fields.getByRole('button', { name: 'Coverage', exact: true }).click();
  await expect(fields.getByText(/OpenEXR headers · Complete/)).toBeVisible({ timeout: 65_000 });
  await expect(fields.getByText(/OpenEXR chunk layout · Invalid or damaged/)).toBeVisible();

  const evidence = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: sha(await readFile(executable)),
    synthetic: Object.keys(fixtures).length - reference.length, reference: reference.length, exactPreviewPixels: true,
    independentChunkCoverage: true, controlledViews: true, privateDataExcluded: true,
    staleExportBlocked: true, sourcePreserved: true, desktopExport: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} catch (error) {
  if (app) {
    const page = await app.firstWindow();
    await writeFile(path.join(run, 'desktop-state.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  }
  console.error('OpenEXR evidence: ' + run);
  throw error;
} finally {
  core.close();
  await app?.close();
}
