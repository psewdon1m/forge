import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';
import { exrFixture } from './privacy-exr-fixture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const temporary = path.join(root, '.local', 'qualification');
await mkdir(temporary, { recursive: true });
const run = await mkdtemp(path.join(temporary, 'privacy-cleaner-photo-'));
const title = 'Verified photo qualification';
const project = path.join(run, title);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const secret = Buffer.from('PRIVATE_PHOTO_AUTHOR_835729\0');
const policy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
let core = new CoreClient(executable);
let app;
let revision;

function rgb(width, height, color) {
  return Buffer.from(Array.from({ length: width * height }, (_, i) => color(i)).flat());
}
const be16 = n => { const bytes = Buffer.alloc(2); bytes.writeUInt16BE(n); return bytes; };
const be32 = n => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes; };
const be64 = n => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64BE(BigInt(n)); return bytes; };
const withLength = bytes => Buffer.concat([be32(bytes.length), bytes]);
const photoshopBlock = (id, bytes) => Buffer.concat([
  Buffer.from('8BIM'), be16(id), Buffer.alloc(2), withLength(bytes), Buffer.alloc(bytes.length % 2),
]);

function layeredPhotoshop(merged, { malformed = false, large = false, rle = false } = {}) {
  const width = 12, height = 8;
  const pixels = rgb(width, height, i => [40, 60 + i, 178]);
  const planes = Buffer.concat([0, 1, 2].map(channel => Buffer.from(pixels.filter((_, i) => i % 3 === channel))));
  const difference = Buffer.from(planes);
  for (let i = difference.length - 1; i > 0; i--) {
    if (i % width) difference[i] = difference[i] - difference[i - 1];
  }
  const header = Buffer.concat([Buffer.from('8BPS'), be16(large ? 2 : 1), Buffer.alloc(6), be16(3),
    be32(height), be32(width), be16(8), be16(3)]);
  const resources = Buffer.concat([
    photoshopBlock(1057, Buffer.concat([be32(1), Buffer.from([Number(merged)]), be32(0), be32(0), be32(1)])),
    photoshopBlock(1060, secret),
  ]);
  const hiddenChannel = Buffer.concat([be16(0), Buffer.alloc(width * height, 237)]);
  const extra = Buffer.concat([be32(0), be32(0), Buffer.from([6]), Buffer.from('Hidden'), Buffer.alloc(1)]);
  const sectionLength = large ? be64 : be32;
  const layer = Buffer.concat([be16(1), be32(0), be32(0), be32(height), be32(width), be16(3),
    ...[0, 1, 2].flatMap(channel => [be16(channel), sectionLength(hiddenChannel.length)]),
    Buffer.from('8BIMnorm'), Buffer.from([255, 0, 2, 0]), withLength(extra),
    hiddenChannel, hiddenChannel, hiddenChannel]);
  const layers = Buffer.concat([sectionLength(layer.length), layer, be32(0)]);
  const beforeLayers = Buffer.concat([header, be32(0), withLength(resources)]);
  const rows = Array.from({ length: height * 3 }, (_, row) =>
    Buffer.concat([Buffer.from([width - 1]), planes.subarray(row * width, (row + 1) * width)]));
  const encoded = rle ? Buffer.concat([...rows.map(row => (large ? be32 : be16)(row.length)), ...rows])
    : deflateSync(difference);
  return { width, height, pixels, layerLengthOffset: beforeLayers.length, bytes: Buffer.concat([beforeLayers,
    sectionLength(layers.length), layers, be16(rle ? 1 : 3), malformed ? encoded.subarray(0, -2) : encoded]) };
}

function tiff(pages) {
  const header = Buffer.from([73, 73, 42, 0, 8, 0, 0, 0]);
  const ifdSize = 2 + 12 * 12 + 4;
  let payloadOffset = header.length + ifdSize * pages.length;
  const tables = [];
  const attachments = [];
  for (const [index, { width, height, pixels, orientation = 1 }] of pages.entries()) {
    const tags = [
      [256, 4, 1, width], [257, 4, 1, height], [258, 3, 3, payloadOffset], [259, 3, 1, 1],
      [262, 3, 1, 2], [270, 2, secret.length, payloadOffset + 6], [273, 4, 1, payloadOffset + 6 + secret.length],
      [274, 3, 1, orientation], [277, 3, 1, 3], [278, 4, 1, height], [279, 4, 1, pixels.length], [284, 3, 1, 1],
    ];
    const ifd = Buffer.alloc(ifdSize);
    ifd.writeUInt16LE(tags.length);
    tags.forEach(([tag, type, count, value], offset) => {
      const position = 2 + offset * 12;
      ifd.writeUInt16LE(tag, position);
      ifd.writeUInt16LE(type, position + 2);
      ifd.writeUInt32LE(count, position + 4);
      ifd.writeUInt32LE(value, position + 8);
    });
    if (index + 1 < pages.length) ifd.writeUInt32LE(header.length + (index + 1) * ifdSize, ifd.length - 4);
    const payload = Buffer.concat([Buffer.from([8, 0, 8, 0, 8, 0]), secret, pixels]);
    tables.push(ifd);
    attachments.push(payload);
    payloadOffset += payload.length;
  }
  return Buffer.concat([header, ...tables, ...attachments]);
}

async function avifSample(name, { tagged = true, animated = false, hdrTransfer, hdrDepth = 10, fullRange = false } = {}) {
  const filename = path.join(run, name + '.avif');
  const pixelFormat = hdrTransfer && hdrDepth === 10 ? 'yuv420p10le' : 'yuv420p';
  const description = hdrTransfer ? `bt2020:${hdrTransfer}:bt2020nc` : 'bt709:iec61966-2-1:bt709';
  const [primaries, transfer, space] = description.split(':');
  const parameters = tagged
    ? `,setparams=range=${fullRange ? 'full' : 'limited'}:color_primaries=${primaries}:color_trc=${transfer}:colorspace=${space}`
    : '';
  const encoder = spawnSync(process.env.FORGE_MEDIA_FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin',
    '-f', 'lavfi', '-i', `color=c=orange:size=32x24,format=${pixelFormat}${parameters}`,
    '-frames:v', animated ? '2' : '1', '-threads', '1', '-c:v', 'libaom-av1', '-still-picture', animated ? '0' : '1',
    '-pix_fmt', pixelFormat, '-f', 'avif', filename], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  assert.ifError(encoder.error);
  assert.equal(encoder.status, 0, encoder.stderr);
  return readFile(filename);
}

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function portal(type, label, x, y, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function wire(nodeId, portId, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: target, portId: input } });
}
function verify(args, bytes) {
  const result = spawnSync(executable, args, {
    input: bytes, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 30_000, windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
async function pngProof(file, region) {
  return app.evaluate(async ({ nativeImage }, { filename, mask }) => {
    const image = nativeImage.createFromPath(filename);
    const { width, height } = image.getSize();
    const bgra = image.toBitmap();
    const rgb = Buffer.alloc(width * height * 3);
    for (let i = 0, j = 0; i < bgra.length; i += 4, j += 3) {
      rgb[j] = bgra[i + 2];
      rgb[j + 1] = bgra[i + 1];
      rgb[j + 2] = bgra[i];
    }
    if (mask) {
      for (let y = mask.y0; y < mask.y1; y++) {
        rgb.fill(0, (y * width + mask.x0) * 3, (y * width + mask.x1) * 3);
      }
    }
    const hash = await crypto.subtle.digest('SHA-256', rgb);
    return { width, height, pixelSha256: Buffer.from(hash).toString('hex') };
  }, { filename: file, mask: region });
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  const camera = await readFile(process.env.FORGE_CLEANER_PHOTO_RAW);
  const heic = await readFile(process.env.FORGE_CLEANER_PHOTO_HEIC);
  const psd = layeredPhotoshop(true);
  const psb = layeredPhotoshop(true, { large: true });
  const psbPackbits = layeredPhotoshop(true, { large: true, rle: true });
  const exr = exrFixture();
  const taggedExr = exrFixture({ id: 'lin_rec709_scene' });
  const avif = await avifSample('tagged-sdr');
  const fullRangeAvif = await avifSample('tagged-sdr-full', { fullRange: true });
  const avifPrivate = Buffer.from('PRIVATE_AVIF_FREE_BOX_OWNER_8549');
  const avifWithPrivateBox = Buffer.concat([avif, be32(avifPrivate.length + 8), Buffer.from('free'), avifPrivate]);
  const portrait = { width: 4, height: 3, orientation: 6, pixels: rgb(4, 3, i => [70 + i, 92, 110 - i]) };
  const rotated = rgb(3, 4, i => {
    const source = (portrait.height - 1 - (i % 3)) * portrait.width + Math.floor(i / 3);
    return [...portrait.pixels.subarray(source * 3, source * 3 + 3)];
  });
  const pages = [{ width: 19, height: 13, pixels: rgb(19, 13, () => [19, 65, 192]) },
    { width: 11, height: 7, pixels: rgb(11, 7, () => [192, 37, 13]) }];
  const originals = { '01-oriented.tif': tiff([portrait]), '02-pages.tiff': tiff(pages),
    '03-private-layer.psd': psd.bytes, '04-raw.RAF': camera, '05-single.HEIC': heic,
    '06-private-layer.psb': psb.bytes, '07-private-packbits.PSB': psbPackbits.bytes,
    '08-chromaticities.exr': exr.bytes, '09-linear-rec709-id.exr': taggedExr.bytes,
    '10-tagged-sdr.avif': avifWithPrivateBox, '11-tagged-sdr-full.avif': fullRangeAvif };
  const cases = [['Safe', 'safe', 'good'], ['Uncompromising', 'uncompromising', 'good'], ['Partial', 'uncompromising', 'partial']];
  for (const folder of ['good', 'partial', ...cases.map(([label]) => 'release-' + label)]) await mkdir(path.join(project, folder));
  for (const [name, bytes] of Object.entries(originals)) await writeFile(path.join(project, 'good', name), bytes);
  const badHeic = Buffer.from(heic);
  badHeic.write('irot', badHeic.indexOf('ispe'), 4, 'ascii');
  await writeFile(path.join(project, 'partial', '01-good.TIFF'), originals['01-oriented.tif']);
  await writeFile(path.join(project, 'partial', '02-no-composite.psd'), layeredPhotoshop(false).bytes);
  await writeFile(path.join(project, 'partial', '03-truncated-composite.psd'), layeredPhotoshop(true, { malformed: true }).bytes);
  await writeFile(path.join(project, 'partial', '04-unverified-rotation.HEIC'), badHeic);
  await writeFile(path.join(project, 'partial', '05-no-composite.psb'), layeredPhotoshop(false, { large: true }).bytes);
  const invalidPsb = Buffer.from(psb.bytes);
  invalidPsb.writeBigUInt64BE(0xffff_ffff_ffff_ffffn, psb.layerLengthOffset);
  await writeFile(path.join(project, 'partial', '06-overflow-layer-size.PSB'), invalidPsb);
  for (const [name, options] of [
    ['07-window-mismatch', { cropped: true }], ['08-extra-channel', { extraChannel: true }],
    ['09-non-finite', { nonfinite: true }], ['10-untagged', { chromaticities: false }],
    ['11-color-conflict', { id: 'lin_ap1_scene', chromaticities: true }],
  ]) await writeFile(path.join(project, 'partial', name + '.exr'), exrFixture(options).bytes);
  await writeFile(path.join(project, 'partial', '12-incomplete-pixels.exr'), exr.bytes.subarray(0, -3));
  await writeFile(path.join(project, 'partial', '13-untagged.avif'), await avifSample('untagged', { tagged: false }));
  await writeFile(path.join(project, 'partial', '14-animated.avif'), await avifSample('animated', { animated: true }));
  await writeFile(path.join(project, 'partial', '15-hlg-8bit.avif'), await avifSample('hlg-8bit', { hdrTransfer: 'arib-std-b67', hdrDepth: 8 }));
  const colorConflict = Buffer.from(avif);
  const colorRange = colorConflict.indexOf('colrnclx') + 14;
  assert.equal(colorConflict[colorRange], 0);
  colorConflict[colorRange] = 128;
  await writeFile(path.join(project, 'partial', '16-inconsistent-color.avif'), colorConflict);
  const inspector = await portal('metadata', 'Photo Metadata Inspection', 680, 0);
  for (const [index, [label, mode, folder]] of cases.entries()) {
    const y = 285 * index;
    const directory = await portal('directory', label + ' input', -360, y, { folder: [folder] });
    const cleaner = await portal('metadata-cleaner', label + ' Cleaner', 0, y,
      { config: { cleanerOptionsSchemaVersion: 2, mode } });
    const saver = await portal('saver', label + ' output', 360, y, { config: { ...policy, folder: 'release-' + label } });
    const button = await portal('signal-button', label + ' Signal', -360, y - 105);
    await wire(directory, 'files', cleaner, 'files');
    await wire(button, 'signal', cleaner, 'trigger');
    await wire(cleaner, 'files', saver, 'files');
    await wire(cleaner, 'signal', saver, 'trigger');
    if (index === 0) await wire(directory, 'files', inspector, 'files');
  }
  core.close();
  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });
  const desktop = await app.firstWindow();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  await chromeCommand(desktop, 'File', 'Projects');
  await desktop.getByRole('button', { name: 'Open project', exact: true }).click();
  await desktop.getByRole('button', { name: 'Fit all', exact: true }).click();
  const inspected = await desktop.evaluate(async targetId => {
    const api = window.forge.project;
    const { value: view } = await api.view();
    const selection = { projectId: view.space.projectId, targetId };
    const result = await api.runMetadata({ ...selection, operationId: crypto.randomUUID(), baseRevision: view.revision });
    if (!result.ok) return result;
    const details = { ...selection, resultId: result.value.id };
    const inventory = await api.metadataFiles({ ...details, limit: 16, offset: 0 });
    if (!inventory.ok) return inventory;
    const files = inventory.value.files.filter(file => ['avif', 'psb', 'exr'].includes(file.asset.format));
    return { ok: true, files, previews: await Promise.all(files.map(file =>
      api.metadataPreview({ ...details, versionId: file.asset.versionId }))) };
  }, inspector);
  assert(inspected.ok, JSON.stringify(inspected.error));
  assert.deepEqual(inspected.files.filter(file => file.asset.format !== 'avif').map(file => [file.asset.format, file.image?.width, file.image?.height]), [
    ['psb', psb.width, psb.height], ['psb', psb.width, psb.height],
    ['exr', exr.width, exr.height], ['exr', taggedExr.width, taggedExr.height],
  ]);
  assert.equal(inspected.files.filter(file => file.asset.format === 'avif').length, 2);
  assert(inspected.previews.every(reply => reply.ok && reply.value?.kind === 'image' && reply.value.src.startsWith('data:image/png;')));
  const first = new Map();
  for (const label of ['Safe', 'Uncompromising']) {
    await desktop.getByRole('article', { name: label + ' Signal', exact: true }).getByRole('button', { name: 'Send signal' }).click();
    const destination = path.join(project, 'release-' + label, 'publication');
    const names = ['file-0001.png', 'file-0002.pdf', 'file-0003.png', 'file-0004.png', 'file-0005.png',
      'file-0006.png', 'file-0007.png', 'file-0008.png', 'file-0009.png', 'file-0010.png', 'file-0011.png'];
    await expect.poll(() => readdir(destination).catch(() => []), { timeout: 60_000 }).toEqual(names);
    for (const name of names) {
      const file = path.join(destination, name);
      const bytes = await readFile(file);
      assert(!bytes.includes(secret) && !bytes.includes('FORGE_PRIVATE_AUTHOR_2197') && !bytes.includes('PRIVATE_OPENEXR_OWNER_8159') && !bytes.includes(avifPrivate));
      if (label === 'Safe') first.set(name, digest(bytes));
      else assert.equal(digest(bytes), first.get(name));
      if (name.endsWith('.pdf')) {
        const manifest = Buffer.from(JSON.stringify(pages.map(({ width, height, pixels }) => ({
          width, height, widthMpt: width * 750, heightMpt: height * 750, pixelSha256: digest(pixels),
        }))));
        assert.equal(verify(['--verify-privacy-pdf'], Buffer.concat([be32(manifest.length), manifest, bytes])).sha256, digest(bytes));
      } else {
        const { width, height, pixelSha256 } = await pngProof(file);
        assert.equal(verify(['--verify-privacy-png', String(width), String(height), pixelSha256], bytes).sha256, digest(bytes));
        if (name === 'file-0001.png') assert.deepEqual([width, height, pixelSha256], [3, 4, digest(rotated)]);
        if (name === 'file-0003.png') assert.deepEqual([width, height, pixelSha256], [psd.width, psd.height, digest(psd.pixels)]);
        if (name === 'file-0004.png') assert(width * height > 1_000_000);
        if (name === 'file-0005.png') assert.deepEqual([width, height], [1280, 720]);
        if (name === 'file-0006.png') assert.deepEqual([width, height, pixelSha256], [psb.width, psb.height, digest(psb.pixels)]);
        if (name === 'file-0007.png') assert.deepEqual([width, height, pixelSha256], [psbPackbits.width, psbPackbits.height, digest(psbPackbits.pixels)]);
        if (name === 'file-0008.png') assert.deepEqual([width, height, pixelSha256], [exr.width, exr.height, digest(exr.pixels)]);
        if (name === 'file-0009.png') assert.deepEqual([width, height, pixelSha256], [taggedExr.width, taggedExr.height, digest(taggedExr.pixels)]);
        if (name === 'file-0010.png' || name === 'file-0011.png') assert.deepEqual([width, height], [32, 24]);
      }
    }
  }
  await desktop.getByRole('article', { name: 'Partial Signal', exact: true }).getByRole('button', { name: 'Send signal' }).click();
  await expect(desktop.getByRole('article', { name: 'Partial Cleaner', exact: true }).getByRole('alert'))
    .toContainText('1 of 16 files cleaned', { timeout: 60_000 });
  await assert.rejects(readdir(path.join(project, 'release-Partial', 'publication')), { code: 'ENOENT' });
  for (const [name, bytes] of Object.entries(originals)) assert.equal(digest(await readFile(path.join(project, 'good', name))), digest(bytes));

  const region = { x0: 4, y0: 3, x1: 12, y1: 11 };
  const published = path.join(project, 'release-Safe', 'publication');
  const sources = [
    ['raw', '01-camera.RAF', camera, await pngProof(path.join(published, 'file-0004.png'), region)],
    ['heic', '02-source.HEIC', heic, await pngProof(path.join(published, 'file-0005.png'), region)],
    ['avif', '03-source.avif', avifWithPrivateBox, await pngProof(path.join(published, 'file-0010.png'), region)],
  ];
  await app.close();
  app = undefined;
  core = new CoreClient(executable);
  await request({ kind: 'open', directory: project });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['redaction-input', 'release-photo-redaction']) await mkdir(path.join(project, folder));
  for (const [, name, bytes] of sources) await writeFile(path.join(project, 'redaction-input', name), bytes);
  const input = await portal('directory', 'Camera image input', 0, 0, { folder: ['redaction-input'] });
  const redaction = await portal('content-redaction', 'Camera image redaction', 0, 0);
  const saver = await portal('saver', 'Camera image verified output', 0, 0, { config: { ...policy, folder: 'release-photo-redaction' } });
  await wire(input, 'files', redaction, 'files');
  await wire(redaction, 'files', saver, 'files');
  const { files } = await request({ kind: 'redactionInputs', targetId: redaction });
  assert.equal(files.length, sources.length);
  const approved = new Map();
  const regions = [region];
  for (const { format, sourceVersion } of files) {
    const [, , , { width, height, pixelSha256 }] = sources.find(([kind]) => kind === format);
    const result = await request({ kind: 'redactionPreview', targetId: redaction, sourceVersion, regions });
    const bytes = Buffer.from(result.png, 'base64');
    verify(['--verify-privacy-png', String(width), String(height), pixelSha256], bytes);
    await request({ kind: 'approveRedaction', targetId: redaction, sourceVersion, regions, approvalToken: result.approvalToken });
    approved.set(format, bytes);
  }
  assert.equal((await request({ kind: 'runRedaction', targetId: redaction, operationId: randomUUID() })).count, sources.length);
  const destination = path.join(project, 'release-photo-redaction');
  assert.equal(await request({ kind: 'publishVerifiedExport', targetId: saver, baseRevision: revision, operationId: randomUUID(), destination }), sources.length);
  assert.deepEqual(await readdir(path.join(destination, 'publication')), ['file-0001.png', 'file-0002.png', 'file-0003.png']);
  for (const [i, [format, name, original]] of sources.entries()) {
    assert.deepEqual(await readFile(path.join(destination, 'publication', `file-000${i + 1}.png`)), approved.get(format));
    assert.deepEqual(await readFile(path.join(project, 'redaction-input', name)), original);
  }
  await writeFile(path.join(project, 'redaction-input', '04-inconsistent-color.avif'), colorConflict);
  await writeFile(path.join(project, 'redaction-input', '05-truncated.RAF'), camera.subarray(0, 64));
  const { files: updated } = await request({ kind: 'redactionInputs', targetId: redaction });
  const rejected = updated.filter(file => !files.some(approvedFile => approvedFile.sourceVersion === file.sourceVersion));
  assert.deepEqual(rejected.map(file => file.format).sort(), ['avif', 'raw']);
  for (const { sourceVersion } of rejected) {
    const badPreview = await core.request({ kind: 'redactionPreview', targetId: redaction, sourceVersion, regions });
    assert.equal(badPreview.error?.code, 'REDACTION_RENDER_UNSUPPORTED');
  }
  const badRun = await core.request({ kind: 'runRedaction', targetId: redaction, operationId: randomUUID() });
  assert.equal(badRun.ok, false);
  console.log('RAW, HEIC and AVIF Redaction match the masked Cleaner RGB. Truncated RAW and conflicting AVIF blocked the next run.');
  console.log(JSON.stringify({ outcome: 'PASS', run, modes: ['safe', 'uncompromising'], publishedFiles: 22,
    verifiedFormats: ['TIFF', 'multipage TIFF', 'layered PSD', 'RAF', 'HEIC', 'layered and PackBits PSB', 'linear Rec.709 EXR', 'opaque SDR AVIF'],
    originalBytesIntact: true, exactExrPhotoshopAndTiffPixels: true, inspectionAndPreview: true, partialInputsBlockedSignal: true }));
} finally {
  core.close();
  await app?.close();
}
