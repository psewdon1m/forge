import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { avifGrid, encodeGridTiles, encodeHdrHeicGridTile, encodeHeicGridTiles, encodeHdrTiles, heicGrid, heicHdrSingle } from './privacy-avif-grid-fixture.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const ffmpeg = slot ? path.join(slot, 'resources', 'bin', 'metadata-tools', 'ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
assert(ffmpeg, 'The pinned FFmpeg is required to qualify the HEIF grid profiles');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-heif-grid-'));
const title = 'HEIF grid qualification';
const project = path.join(run, title);
const core = new CoreClient(executable);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const rasterPolicy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
const settings = mode => ({ config: { cleanerOptionsSchemaVersion: 2, mode } });
let app;
let revision;

function worker(program, args, input) {
  const result = spawnSync(nativeToolPath(program), args, { input, timeout: 30_000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

function tilePaths({ order, fullRange, format, hdr }) {
  const prefix = hdr ? `${hdr}-${format}` : format === 'heic' ? 'hevc-tile' : 'tile';
  const extension = format === 'heic' ? 'mp4' : 'avif';
  return order.map(id => path.join(run, `${prefix}-${fullRange ? 'full' : 'limited'}-${id - 10}.${extension}`));
}

function hlgScene(sample) {
  const bounded = Math.min(1, Math.max(0, sample));
  return bounded <= 0.5 ? bounded ** 2 / 3 : (Math.exp((bounded - 0.55991073) / 0.17883277) + 0.28466892) / 12;
}

function referenceGrid(profile) {
  const { width, height, fullRange, format, hdr, single } = profile;
  const range = fullRange ? 'pc' : 'tv';
  const files = tilePaths(profile);
  const chroma = format === 'heic' ? ':in_h_chr_pos=0:in_v_chr_pos=128' : '';
  const assemble = single ? '[0:v]' : '[0:v][1:v][2:v][3:v]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0,';
  const hdrRange = fullRange ? 'full' : 'limited';
  const hdrSiting = format === 'heic' ? 'left' : 'center';
  const convert = hdr === 'pq'
    ? `zscale=pin=2020:min=2020_ncl:tin=smpte2084:rin=${hdrRange}:cin=${hdrSiting}:p=709:m=gbr:t=linear:r=full:npl=100,` +
      'format=gbrpf32le,tonemap=mobius:param=0.3:desat=0:peak=100,' +
      'zscale=pin=709:min=gbr:tin=linear:rin=full:p=709:m=gbr:t=iec61966-2-1:r=full:npl=100,format=gbrp,scale=out_range=pc,format=rgb24'
    : hdr === 'hlg'
      ? `zscale=pin=2020:min=2020_ncl:tin=arib-std-b67:rin=${hdrRange}:cin=${hdrSiting}:p=2020:m=gbr:t=arib-std-b67:r=full,format=gbrpf32le`
      : `scale=in_color_matrix=bt709:in_range=${range}:out_range=pc:flags=accurate_rnd+full_chroma_int${chroma},format=rgb24`;
  const filter = `${assemble}crop=${width}:${height}:0:0,${convert}[result]`;
  const pixels = worker(ffmpeg, ['-hide_banner', '-v', 'error', '-nostdin', '-filter_complex_threads', '1',
    ...files.flatMap(file => ['-threads', '1', '-i', file]), '-filter_complex', filter, '-map', '[result]', '-frames:v', '1',
    '-threads', '1', '-c:v', 'rawvideo', '-f', 'rawvideo', 'pipe:1']);
  if (hdr !== 'hlg') {
    assert.equal(pixels.length, width * height * 3);
    return pixels;
  }

  const plane = width * height * 4;
  assert.equal(pixels.length, plane * 3);
  const reference = Buffer.alloc(pixels.length);
  for (let at = 0; at < plane; at += 4) {
    const g = hlgScene(pixels.readFloatLE(at));
    const b = hlgScene(pixels.readFloatLE(at + plane));
    const r = hlgScene(pixels.readFloatLE(at + plane * 2));
    const gain = 10 * (0.2627 * r + 0.6780 * g + 0.0593 * b) ** 0.2;
    reference.writeFloatLE(gain * g, at);
    reference.writeFloatLE(gain * b, at + plane);
    reference.writeFloatLE(gain * r, at + plane * 2);
  }
  const filterLinear = 'zscale=pin=2020:min=gbr:tin=linear:rin=full:p=709:m=gbr:t=linear:r=full,' +
    'format=gbrpf32le,tonemap=mobius:param=0.3:desat=0:peak=10,' +
    'zscale=pin=709:min=gbr:tin=linear:rin=full:p=709:m=gbr:t=iec61966-2-1:r=full:npl=100,format=gbrp,scale=out_range=pc,format=rgb24';
  return worker(ffmpeg, ['-hide_banner', '-v', 'error', '-nostdin', '-filter_threads', '1', '-f', 'rawvideo',
    '-pixel_format', 'gbrpf32le', '-video_size', `${width}x${height}`, '-i', 'pipe:0', '-vf', filterLinear, '-frames:v', '1',
    '-threads', '1', '-c:v', 'rawvideo', '-f', 'rawvideo', 'pipe:1'], reference);
}

function checkNeutralToneCurve(profile, pixels) {
  const [file] = tilePaths(profile);
  const yuv = worker(ffmpeg, ['-hide_banner', '-v', 'error', '-nostdin', '-threads', '1', '-i', file,
    '-frames:v', '1', '-threads', '1', '-c:v', 'rawvideo', '-f', 'rawvideo', 'pipe:1']);
  assert.equal(yuv.length, profile.width * profile.height * 3);
  const pqM1 = 2610 / 16384;
  const pqM2 = 2523 / 32;
  const peak = profile.hdr === 'hlg' ? 10 : 100;
  const knee = 0.3;
  const a = -(knee ** 2) * (peak - 1) / (knee ** 2 - 2 * knee + peak);
  const b = (knee ** 2 - 2 * knee * peak + peak) / (peak - 1);
  for (let x = 0; x < profile.width; x++) {
    const index = 32 * profile.width + x;
    const sample = yuv.readUInt16LE(index * 2);
    const normalized = profile.fullRange ? sample / 1023 : (sample - 64) / 876;
    const pq = Math.max(0, normalized) ** (1 / pqM2);
    const linear = profile.hdr === 'hlg'
      ? peak * hlgScene(normalized) ** 1.2
      : peak * (Math.max(0, pq - 3424 / 4096) / (2413 / 128 - 2392 / 128 * pq)) ** (1 / pqM1);
    const tone = linear <= knee ? linear : (b + knee) ** 2 / (b - a) * (linear + a) / (linear + b);
    const srgb = tone <= 0.0031308 ? 12.92 * tone : 1.055 * tone ** (1 / 2.4) - 0.055;
    const expected = 255 * Math.max(0, Math.min(1, srgb));
    for (let channel = 0; channel < 3; channel++) {
      const actual = pixels[index * 3 + channel];
      assert(Math.abs(actual - expected) <= 2, `${profile.name} x=${x} actual=${actual} expected=${expected}`);
    }
  }
}

function checkPng(bytes, profile, expected, tolerance = 0) {
  const pixels = tolerance === 0 ? expected : worker(ffmpeg, ['-hide_banner', '-v', 'error', '-nostdin', '-f', 'png_pipe',
    '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'rgb24', '-threads', '1', '-c:v', 'rawvideo', '-f', 'rawvideo', 'pipe:1'], bytes);
  assert.equal(pixels.length, expected.length);
  for (let index = 0; tolerance !== 0 && index < pixels.length; ++index) {
    assert(Math.abs(pixels[index] - expected[index]) <= tolerance, `${profile.name} color at byte ${index}`);
  }
  const verified = JSON.parse(worker(executable, ['--verify-privacy-png', String(profile.width), String(profile.height), digest(pixels)], bytes));
  assert.equal(verified.sha256, digest(bytes));
  assert(!bytes.includes('PRIVATE_HEIF_GRID_CANARY') && !bytes.includes('av1C') && !bytes.includes('hvcC'));
  return pixels;
}

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function node(type, label, x, y, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: `forge.${type}`, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function connect(source, output, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: source, portId: output }, target: { nodeId: target, portId: input } });
}
async function route(source, type, label, folder, y, settings) {
  const producer = await node(type, label, 420, y, settings);
  const saver = await node('saver', `${label} Saver`, 810, y, { config: { folder, ...rasterPolicy } });
  await connect(source, 'files', producer, 'files');
  await connect(producer, 'files', saver, 'files');
  await connect(producer, 'signal', saver, 'trigger');
  return producer;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['sources', 'mixed', 'safe', 'strict', 'blocked', 'redacted']) await mkdir(path.join(project, folder));
  const limited = await encodeGridTiles(ffmpeg, run);
  const full = await encodeGridTiles(ffmpeg, run, true);
  const limitedHeic = await encodeHeicGridTiles(ffmpeg, run);
  const fullHeic = await encodeHeicGridTiles(ffmpeg, run, true);
  const pqHeic8 = await encodeHdrHeicGridTile(ffmpeg, run);
  const pqAvif = await encodeHdrTiles(ffmpeg, run, 'avif', false);
  const pqHeic = await encodeHdrTiles(ffmpeg, run, 'heic', true);
  const hlgAvif = await encodeHdrTiles(ffmpeg, run, 'avif', false, 'hlg');
  const hlgHeic = await encodeHdrTiles(ffmpeg, run, 'heic', true, 'hlg');
  const pictures = [
    { name: '01-cropped.avif', format: 'avif', width: 118, height: 104, order: [10, 11, 12, 13], fullRange: false, tiles: limited },
    { name: '02-reordered.avif', format: 'avif', width: 128, height: 102, order: [13, 11, 10, 12], fullRange: true, gridInMdat: true,
      tileColor: 1, tiles: full },
    { name: '03-cropped.heic', format: 'heic', width: 118, height: 104, order: [10, 11, 12, 13], fullRange: false, tiles: limitedHeic },
    { name: '04-reordered.heic', format: 'heic', width: 128, height: 102, order: [13, 11, 10, 12], fullRange: true,
      gridInMdat: true, declareColor: false, declarePixels: false, tiles: fullHeic },
    { name: '05-pq-grid.avif', format: 'avif', width: 118, height: 104, order: [10, 11, 12, 13], fullRange: false,
      hdr: 'pq', tiles: pqAvif },
    { name: '06-pq-grid.heic', format: 'heic', width: 128, height: 102, order: [13, 11, 10, 12], fullRange: true,
      hdr: 'pq', tiles: pqHeic, staticPeak: 2000 },
    { name: '07-pq-single.avif', format: 'avif', width: 64, height: 64, order: [10], fullRange: false,
      hdr: 'pq', single: true, tiles: pqAvif },
    { name: '08-pq-single.heic', format: 'heic', width: 64, height: 64, order: [10], fullRange: true,
      hdr: 'pq', single: true, declareColor: false, tiles: pqHeic },
    { name: '09-hlg-grid.avif', format: 'avif', width: 118, height: 104, order: [10, 11, 12, 13], fullRange: false,
      hdr: 'hlg', staticPeak: 1000, tiles: hlgAvif },
    { name: '10-hlg-grid.heic', format: 'heic', width: 128, height: 102, order: [13, 11, 10, 12], fullRange: true,
      hdr: 'hlg', declareColor: false, staticPeak: 4000, tiles: hlgHeic },
    { name: '11-hlg-single.avif', format: 'avif', width: 64, height: 64, order: [10], fullRange: false,
      hdr: 'hlg', single: true, tiles: hlgAvif },
    { name: '12-hlg-single.heic', format: 'heic', width: 64, height: 64, order: [10], fullRange: true,
      hdr: 'hlg', single: true, staticPeak: 1000, tiles: hlgHeic },
    { name: '13-hlg-static-variant.heic', format: 'heic', width: 64, height: 64, order: [10], fullRange: true,
      hdr: 'hlg', single: true, staticPeak: 4000, tiles: hlgHeic },
  ].map(profile => {
    const { format, single, tiles } = profile;
    const input = single
      ? format === 'heic' ? heicHdrSingle(tiles[0], profile) : tiles[0]
      : (format === 'heic' ? heicGrid : avifGrid)(tiles, profile);
    const rgb = referenceGrid(profile);
    if (single && profile.hdr) checkNeutralToneCurve(profile, rgb);
    return { ...profile, input, rgb };
  });
  const outputs = pictures.map((_, index) => `file-${String(index + 1).padStart(4, '0')}.png`);
  for (const picture of pictures) await writeFile(path.join(project, 'sources', picture.name), picture.input);
  const malformed = [
    ['missing-tile.avif', { order: [10, 11, 12] }],
    ['cycle.avif', { order: [1, 11, 12, 13] }],
    ['duplicate-tile.avif', { order: [10, 10, 11, 12] }],
    ['contradictory-color.avif', { fullRange: true }],
    ['external-data.avif', { externalIndex: 2 }],
    ['unbound-visible-image.avif', { childHidden: false }],
    ['odd-chroma-boundary.avif', { height: 103 }],
    ['uncovered-canvas.avif', { width: 136 }],
    ['auxiliary-image.avif', { auxiliary: true }],
    ['overlapping-extents.avif', { overlap: true }],
    ['tile-budget.avif', { gridRows: 1, gridColumns: 65, order: Array(65).fill(10) }],
  ];
  await writeFile(path.join(project, 'mixed', '00-approved.avif'), pictures[0].input);
  for (const [name, invalid] of malformed) {
    const tiles = name === 'duplicate-tile.avif' ? limited.slice(0, 3) : limited;
    await writeFile(path.join(project, 'mixed', name), avifGrid(tiles, invalid));
  }
  const invalidHeic = [
    ['hevc-repeat-picture.heic', limitedHeic, { repeatFrame: true }],
    ['hevc-truncated-config.heic', limitedHeic, { truncatedConfig: true }],
    ['hevc-conflicting-container-range.heic', limitedHeic, { fullRange: true }],
    ['hevc-mixed-coded-range.heic', [fullHeic[0], ...limitedHeic.slice(1)], { declareColor: false }],
    ['hevc-pq-under-sdr-declaration.heic', [pqHeic8, ...limitedHeic.slice(1)], {}],
  ];
  for (const [name, tiles, options] of invalidHeic) {
    await writeFile(path.join(project, 'mixed', name), heicGrid(tiles, options));
  }
  const invalidHdr = [
    ['pq-avif-false-range.avif', avifGrid(pqAvif, { hdr: 'pq', fullRange: true })],
    ['pq-avif-false-depth.avif', avifGrid(pqAvif, { hdr: 'pq', depth: 8 })],
    ['pq-heic-mixed-profile.heic', heicGrid([limitedHeic[0], ...pqHeic.slice(1)], { hdr: 'pq', fullRange: true })],
    ['pq-heic-understated-bit-depth.heic', heicHdrSingle(pqHeic[0], { falseDepth: true, declareColor: false })],
    ['hlg-heic-under-pq-claim.heic', heicHdrSingle(hlgHeic[0], { fullRange: true })],
    ['hlg-hint-under-pq-sps.heic', heicHdrSingle(pqHeic[0], { fullRange: true, declareColor: false, forceHlgHint: true })],
    ['hlg-mixed-transfer.heic', heicGrid([pqHeic[0], ...hlgHeic.slice(1)], { hdr: 'hlg', declareColor: false })],
    ['hlg-short-content-light.avif', avifGrid(hlgAvif, { hdr: 'hlg', staticPeak: 1000, malformedStatic: true })],
    ['hlg-essential-mastering-display.heic', heicHdrSingle(hlgHeic[0], { hdr: 'hlg', fullRange: true, staticPeak: 4000, essentialStatic: true })],
    ['sdr-with-hdr-properties.avif', avifGrid(limited, { staticPeak: 1000 })],
  ];
  for (const [name, bytes] of invalidHdr) await writeFile(path.join(project, 'mixed', name), bytes);

  const sources = await node('directory', 'Grid files', 0, 0, { folder: ['sources'] });
  const mixed = await node('directory', 'Mixed images', 0, 700, { folder: ['mixed'] });
  const safe = await route(sources, 'metadata-cleaner', 'Safe grid', 'safe', 0, settings('safe'));
  const strict = await route(sources, 'metadata-cleaner', 'Uncompromising grid', 'strict', 350, settings('uncompromising'));
  const blocked = await route(mixed, 'metadata-cleaner', 'Blocked mixed grid', 'blocked', 700, settings('uncompromising'));
  const redaction = await route(sources, 'content-redaction', 'Grid Redaction', 'redacted', 1050);
  const sourceInspector = await node('metadata', 'Source grid Inspection', 420, 1400);
  const inspector = await node('metadata', 'Redacted grid Inspection', 810, 1400);
  const safeReport = await node('dataset', 'Safe color report', 815, 1700);
  const strictReport = await node('dataset', 'Uncompromising color report', 1110, 1700);
  await connect(sources, 'files', sourceInspector, 'files');
  await connect(redaction, 'files', inspector, 'files');
  await connect(safe, 'data', safeReport, 'data');
  await connect(strict, 'data', strictReport, 'data');
  const basic = await request({ kind: 'runMetadata', request: { targetId: sourceInspector, baseRevision: revision, operationId: randomUUID() } });
  const { files: reported } = await request({ kind: 'metadataFiles', targetId: sourceInspector, resultId: basic.id, offset: 0, limit: 20 });
  for (const picture of pictures) {
    const source = reported.find(item => path.basename(item.asset.name) === picture.name);
    assert(source, picture.name);
    const deep = await request({ kind: 'metadataDeep', targetId: sourceInspector, resultId: basic.id, versionId: source.asset.versionId });
    assert.equal(deep.algorithm, 'forge.metadata.deep.v21');
    const field = property => deep.structure.observations.find(item => item.group === picture.format.toUpperCase() && item.property === property)?.value;
    assert.deepEqual(field('Primary picture dimensions'), [picture.width, picture.height], picture.name);
    assert.equal(field(picture.format === 'heic' ? 'Configured bit depth' : 'Coded bit depth'), picture.hdr ? 10 : 8);
    assert.equal(field('Distinct coded tiles'), picture.single ? undefined : new Set(picture.order).size);
    assert.equal(field('Grid rows'), picture.single ? undefined : 2);
    assert.equal(field('Grid columns'), picture.single ? undefined : 2);
    const declaredColor = picture.hdr ? `${picture.hdr.toUpperCase()} · Rec.2020` : 'sRGB · Rec.709';
    assert.equal(field('Declared picture color'), picture.declareColor === false ? undefined : declaredColor);
    assert.equal(field('Content light level property'), picture.staticPeak ? 'Present' : undefined);
    assert.equal(field('Mastering display property'), picture.staticPeak ? 'Present' : undefined);
    const rangeLabel = picture.single ? 'Declared picture color range' : picture.format === 'heic' ? 'Declared grid color range' : 'Grid color range';
    assert.equal(field(rangeLabel),
      picture.declareColor === false ? undefined : picture.fullRange ? 'Full' : 'Limited');
  }
  const { files: inputs } = await request({ kind: 'redactionInputs', targetId: redaction });
  assert.deepEqual(inputs.map(input => [input.format, input.supported, input.paginated]), pictures.map(({ format }) => [format, true, false]));
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } :
      { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const plan = await page.evaluate(async targetId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return api.metadataCleanerStatus({ projectId: space.projectId, targetId });
  }, safe);
  assert(plan.ok, JSON.stringify(plan.error));
  assert.deepEqual(plan.value.plan.formats.map(({ input }) => input).sort(), ['avif', 'heic']);
  assert(plan.value.plan.formats.every(({ warning }) => warning.includes('10-bit PQ and HLG HDR is tone-mapped to 8-bit SDR')));
  const runWorkflow = nodeId => page.evaluate(async id => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    const result = await api.runWorkflow({ projectId: space.projectId, nodeId: id });
    const state = await api.metadataCleanerStatus({ projectId: space.projectId, targetId: id });
    return { failed: result.value?.failed, error: result.error, cleaned: state.value?.last?.cleaned, refused: state.value?.last?.failed };
  }, nodeId);
  for (const [id, report] of [[safe, safeReport], [strict, strictReport]]) {
    const result = await runWorkflow(id);
    assert.deepEqual([result.failed, result.cleaned, result.refused], [0, pictures.length, 0], JSON.stringify(result));
    const data = await page.evaluate(async nodeId => {
      const api = window.forge.project;
      const { space } = (await api.view()).value;
      return api.datasetWorkbook({ projectId: space.projectId, nodeId });
    }, report);
    assert(data.ok, JSON.stringify(data.error));
    const details = JSON.stringify(data.value);
    assert.equal([...details.matchAll(/Tone-mapped 10-bit PQ HDR to 8-bit sRGB PNG/g)].length, 4);
    assert.equal([...details.matchAll(/Tone-mapped 10-bit HLG HDR to 8-bit sRGB PNG/g)].length, 5);
  }
  const bad = await runWorkflow(blocked);
  assert.deepEqual([bad.cleaned, bad.refused], [1, malformed.length + invalidHeic.length + invalidHdr.length], JSON.stringify(bad));
  assert.deepEqual(await readdir(path.join(project, 'blocked')), []);

  const firstRelease = path.join(project, 'safe', 'publication');
  await expect.poll(() => readdir(firstRelease).catch(() => [])).toEqual(outputs);
  for (const [index, picture] of pictures.entries()) {
    picture.canonical = checkPng(await readFile(path.join(firstRelease, outputs[index])), picture, picture.rgb,
      picture.hdr === 'hlg' ? 1 : 0);
  }
  assert.deepEqual(await readFile(path.join(firstRelease, 'file-0012.png')),
    await readFile(path.join(firstRelease, 'file-0013.png')));

  for (const [index, input] of inputs.entries()) {
    const picture = pictures[index];
    const region = picture.single ? { x0: 16, y0: 16, x1: 24, y1: 24 } : { x0: 62, y0: 62, x1: 68, y1: 68 };
    const actual = await page.evaluate(async ({ targetId, sourceVersion, region }) => {
      const api = window.forge.project;
      const { space } = (await api.view()).value;
      const selection = { projectId: space.projectId, targetId, sourceVersion };
      const initial = await api.redactionPreview({ ...selection, regions: [], operationId: crypto.randomUUID() });
      if (!initial.ok) return initial;
      const edit = await api.redactionEditDraft({ ...selection, binding: initial.value.draft.binding, revision: initial.value.draft.revision,
        action: { kind: 'replace', regions: [region] } });
      if (!edit.ok) return edit;
      const preview = await api.redactionPreview({ ...selection, regions: [region], operationId: crypto.randomUUID() });
      if (!preview.ok) return preview;
      const approved = await api.redactionApprove({ ...selection, regions: [region], approvalToken: preview.value.approvalToken });
      return approved.ok ? preview : approved;
    }, { targetId: redaction, sourceVersion: input.sourceVersion, region });
    assert(actual.ok, JSON.stringify(actual.error));
    const redacted = Buffer.from(picture.canonical);
    for (let row = region.y0; row < region.y1; row++) {
      redacted.fill(0, (row * picture.width + region.x0) * 3, (row * picture.width + region.x1) * 3);
    }
    picture.masked = redacted;
    picture.preview = Buffer.from(actual.value.png, 'base64');
    checkPng(picture.preview, picture, redacted);
  }
  const redactedRun = await runWorkflow(redaction);
  assert.equal(redactedRun.failed, 0, JSON.stringify(redactedRun));
  await expect.poll(() => page.evaluate(async targetId => {
    const api = window.forge.project;
    const view = await api.view();
    if (!view.ok) return view.error;
    const selection = { projectId: view.value.space.projectId, targetId };
    const report = await api.metadataStatus(selection);
    if (!report.ok) return report.error;
    if (report.value.state !== 'current' || !report.value.latest) return report.value.state;
    const files = await api.metadataFiles({ ...selection, resultId: report.value.latest.id, offset: 0, limit: 20 });
    return files.ok ? files.value.files.map(file => file.asset.sha256) : files.error;
  }, inspector), { timeout: 45_000 }).toEqual(pictures.map(picture => digest(picture.preview)));
  for (const folder of ['safe', 'strict', 'redacted']) {
    const publication = path.join(project, folder, 'publication');
    await expect.poll(() => readdir(publication).catch(() => [])).toEqual(outputs);
    for (const [index, name] of outputs.entries()) {
      const bytes = await readFile(path.join(publication, name));
      const picture = pictures[index];
      checkPng(bytes, picture, folder === 'redacted' ? picture.masked : picture.canonical);
      if (folder === 'redacted') assert.deepEqual(bytes, picture.preview);
      if (folder === 'strict') assert.deepEqual(bytes, await readFile(path.join(project, 'safe', 'publication', name)));
      assert.deepEqual(await readFile(path.join(project, 'sources', picture.name)), picture.input);
    }
  }
  console.log(JSON.stringify({ outcome: 'PASS', installed: Boolean(slot), run, exactSdrAndPqRgbFromIndependentGridAssembly: true,
    fullAndLimitedRange: true, explicitTileOrder: true, defaultImageFromIdatAndMdat: true, crossTileMask: true,
    inspectorVerifiedGridStructure: true, inspectorAndSaverSameBytes: true, blockedWholeBatch: true,
    formats: ['avif', 'heic'], hevcDecodedParametersVerifiedWithoutContainer: true,
    tenBitPqProfiles: ['single avif', 'grid avif', 'single heic', 'grid heic'], verifiedPqNeutralCurve: true, cleanerDisclosesPqConversion: true,
    tenBitHlgProfiles: ['single avif', 'grid avif', 'single heic', 'grid heic'], verifiedHlgNeutralCurve: true,
    hlgIndependentRgbTolerance: 1, cleanerDisclosesHlgConversion: true, noStaticMasteringInfluence: true,
    malformed: [...malformed, ...invalidHeic, ...invalidHdr].map(([name]) => name) }));
} finally {
  core.close();
  await app?.close();
}
