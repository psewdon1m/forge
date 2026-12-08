import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const bin = active && path.join(installation, 'slots', active.slot, 'resources', 'bin');
const executable = bin ? path.join(bin, 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
const ffmpeg = bin ? path.join(bin, 'metadata-tools', 'ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
assert(executable && ffmpeg);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-jpeg-gain-'));
const title = 'JPEG gain map qualification';
const project = path.join(run, title);
const core = new CoreClient(executable);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const policy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
const marker = (code, bytes) => {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = code;
  head.writeUInt16BE(bytes.length + 2, 2);
  return Buffer.concat([head, bytes]);
};
const insert = (jpeg, ...extra) => Buffer.concat([jpeg.subarray(0, 2), ...extra, jpeg.subarray(2)]);
const canary = 'PRIVATE_GAIN_MAP_COMMENT';
const iso = Buffer.from('urn:iso:std:iso:ts:21496:-1\0');
const mpf = Buffer.from('MPF\0');
const adobe = 'http://ns.adobe.com/hdr-gain-map/1.0/';
const gcontainer = 'http://ns.google.com/photos/1.0/container/';
const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
let revision;

function launch(program, args, input) {
  const reply = spawnSync(nativeToolPath(program), args, { input, timeout: 30_000, windowsHide: true });
  assert.ifError(reply.error);
  assert.equal(reply.status, 0, reply.stderr.toString());
  return reply.stdout;
}

function jpeg(width, height, expression) {
  return launch(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
    '-i', `nullsrc=size=${width}x${height},format=gray,geq=lum='${expression}'`,
    '-frames:v', '1', '-threads', '1', '-c:v', 'mjpeg', '-pix_fmt', 'yuvj444p', '-f', 'mjpeg', 'pipe:1']);
}

function privateExif(thumbnail) {
  const note = Buffer.from('PRIVATE_CAMERA_MAKERNOTE\0');
  const tiff = Buffer.alloc(216 + note.length + thumbnail.length);
  tiff.write('II');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  function ifd(offset, entries, next = 0) {
    tiff.writeUInt16LE(entries.length, offset);
    for (const [index, [tag, type, count, value]] of entries.entries()) {
      const cursor = offset + 2 + index * 12;
      tiff.writeUInt16LE(tag, cursor);
      tiff.writeUInt16LE(type, cursor + 2);
      tiff.writeUInt32LE(count, cursor + 4);
      tiff.writeUInt32LE(value, cursor + 8);
    }
    tiff.writeUInt32LE(next, offset + 2 + entries.length * 12);
  }
  ifd(8, [[0x0112, 3, 1, 6], [0x8769, 4, 1, 50], [0x8825, 4, 1, 68]], 122);
  ifd(50, [[0x927c, 7, note.length, 216]]);
  ifd(68, [[1, 2, 2, 78], [2, 5, 3, 164], [3, 2, 2, 87], [4, 5, 3, 188]]);
  ifd(122, [[0x0103, 3, 1, 6], [0x0201, 4, 1, 216 + note.length], [0x0202, 4, 1, thumbnail.length]]);
  [45, 1, 30, 1, 0, 1, 122, 1, 45, 1, 0, 1].forEach((value, index) => tiff.writeUInt32LE(value, 164 + 4 * index));
  note.copy(tiff, 216);
  thumbnail.copy(tiff, 216 + note.length);
  return marker(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiff]));
}

function linearRgbProfile() {
  function xyz(...values) {
    const tag = Buffer.alloc(20);
    tag.write('XYZ ');
    values.forEach((value, index) => tag.writeInt32BE(Math.round(65_536 * value), 8 + index * 4));
    return tag;
  }
  const curve = Buffer.alloc(16);
  curve.write('curv');
  curve.writeUInt32BE(1, 8);
  curve.writeUInt16BE(256, 12);
  const tags = [
    ['wtpt', xyz(0.9642, 1, 0.8249)], ['rXYZ', xyz(0.4360747, 0.2225045, 0.0139322)],
    ['gXYZ', xyz(0.3850649, 0.7168786, 0.0971045)], ['bXYZ', xyz(0.1430804, 0.0606169, 0.7141733)],
    ['rTRC', curve], ['gTRC', curve], ['bTRC', curve],
  ];
  const header = Buffer.alloc(132 + tags.length * 12);
  header.writeUInt32BE(0x02100000, 8);
  header.write('mntrRGB XYZ ', 12);
  [2026, 1, 1, 0, 0, 0].forEach((value, index) => header.writeUInt16BE(value, 24 + index * 2));
  header.write('acsp', 36);
  header.writeUInt32BE(1, 64);
  xyz(0.9642, 1, 0.8249).copy(header, 68, 8);
  header.writeUInt32BE(tags.length, 128);
  let offset = header.length;
  tags.forEach(([name, bytes], index) => {
    const entry = 132 + index * 12;
    header.write(name, entry);
    header.writeUInt32BE(offset, entry + 4);
    header.writeUInt32BE(bytes.length, entry + 8);
    offset += bytes.length;
  });
  header.writeUInt32BE(offset);
  return Buffer.concat([header, ...tags.map(([, bytes]) => bytes)]);
}

const icc = (index, count, profile) => marker(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0'), Buffer.from([index, count]), profile]));

function xmp(attributes, body = '') {
  return marker(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0' +
    `<rdf:RDF xmlns:rdf="${rdf}"><rdf:Description xmlns:hdr="${adobe}" xmlns:c="${gcontainer}" xmlns:i="${gcontainer}item/" ${attributes}>` +
    `${body}</rdf:Description></rdf:RDF>`));
}

function index(little, size, auxiliaryLength, offset, secondaryType) {
  const tiff = Buffer.alloc(82);
  const u16 = (n, index) => little ? tiff.writeUInt16LE(n, index) : tiff.writeUInt16BE(n, index);
  const u32 = (n, index) => little ? tiff.writeUInt32LE(n, index) : tiff.writeUInt32BE(n, index);
  tiff.write(little ? 'II' : 'MM');
  u16(42, 2);
  u32(8, 4);
  u16(3, 8);
  for (const [at, tag, type, count] of [[10, 0xb000, 7, 4], [22, 0xb001, 4, 1], [34, 0xb002, 7, 32]]) {
    u16(tag, at);
    u16(type, at + 2);
    u32(count, at + 4);
  }
  tiff.write('0100', 18);
  u32(2, 30);
  u32(50, 42);
  u32(0x030000, 50);
  u32(size, 54);
  u32(secondaryType, 66);
  u32(auxiliaryLength, 70);
  u32(offset, 74);
  return marker(0xe2, Buffer.concat([mpf, tiff]));
}

function compound(base, map, { little = false, useIso = false, useXmp = true, hdrBase = false,
  wrongLength = false, extraTail = false, before = 0, after = 0, dirtyPadding = false,
  secondaryType = useIso ? 0x050000 : 0, nestedIndex = false } = {}) {
  const mapMetadata = [];
  if (useXmp) mapMetadata.push(xmp(`hdr:Version="1.0" hdr:BaseRenditionIsHDR="${hdrBase ? 'True' : 'False'}" hdr:GainMapMax="2"`));
  if (useIso) {
    const descriptor = Buffer.alloc(61);
    descriptor[4] = hdrBase ? 0x44 : 0x40;
    // SDR headroom is zero. The HDR alternate has two stops of headroom.
    [0, 1, 2, 1, 0, 1, 2, 1, 1, 1, 0, 1, 0, 1].forEach((value, i) => descriptor.writeUInt32BE(value, 5 + 4 * i));
    mapMetadata.push(marker(0xe2, Buffer.concat([iso, descriptor])));
  }
  if (nestedIndex) mapMetadata.push(index(little, 0, 0, 0, 0));
  const auxiliary = insert(map, ...mapMetadata, marker(0xfe, Buffer.from(canary)));
  const baseMetadata = [];
  if (useXmp) baseMetadata.push(xmp('hdr:Version="1.0"', '<c:Directory><rdf:Seq>' +
    `<rdf:li><c:Item i:Semantic="Primary" i:Mime="image/jpeg" i:Padding="${before}"/></rdf:li>` +
    `<rdf:li><c:Item i:Semantic="GainMap" i:Mime="image/jpeg" i:Length="${auxiliary.length + Number(wrongLength)}" i:Padding="${after}"/></rdf:li>` +
    '</rdf:Seq></c:Directory>'));
  if (useIso) baseMetadata.push(marker(0xe2, Buffer.concat([iso, Buffer.alloc(4)])));
  const headers = Buffer.concat(baseMetadata);
  const primarySize = base.length + headers.length + index(little, 0, 0, 0, 0).length;
  const secondaryOffset = primarySize + before - (2 + headers.length + 8);
  const primary = insert(base, headers, index(little, primarySize, auxiliary.length, secondaryOffset, secondaryType));
  return Buffer.concat([primary, Buffer.alloc(before, dirtyPadding ? 1 : 0), auxiliary, Buffer.alloc(after),
    ...(extraTail ? [Buffer.from('PRIVATE_UNREFERENCED_TRAILER')] : [])]);
}

async function raw(command) {
  return core.request(command);
}
async function request(command) {
  const reply = await raw(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function node(type, label, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x: 0, y: 0 }, content: {
    kind: 'portal', typeId: `forge.${type}`, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function wire(source, sourcePort, target, targetPort) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: source, portId: sourcePort }, target: { nodeId: target, portId: targetPort } });
}
async function route(source, type, output, config) {
  const producer = await node(type, output, { config });
  const saver = await node('saver', output + ' Saver', { config: { folder: output, ...policy } });
  await wire(source, 'files', producer, 'files');
  await wire(producer, 'files', saver, 'files');
  await wire(producer, 'signal', saver, 'trigger');
  return { producer, saver, output };
}
const clean = producer => request({ kind: 'runMetadataCleaner', targetId: producer, operationId: randomUUID() });
const publish = ({ saver, output }) => raw({ kind: 'publishVerifiedExport', targetId: saver, operationId: randomUUID(),
  baseRevision: revision, destination: path.join(project, output) });

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['input', 'mixed', 'safe', 'strict', 'blocked', 'redacted', 'external', 'external-release']) {
    await mkdir(path.join(project, folder));
  }
  const orientation6 = Buffer.from('45786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  const unrotated = jpeg(48, 32, '24+2*X+3*Y');
  const base = insert(unrotated, marker(0xe1, orientation6));
  const darkMap = jpeg(24, 16, '25+4*X');
  const brightMap = jpeg(24, 16, '245-7*Y');
  const xmpCanary = 'PRIVATE_JPEG_XMP_CREATOR';
  const rich = insert(unrotated, privateExif(darkMap),
    marker(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0' +
      `<rdf:RDF xmlns:rdf="${rdf}"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:creator="${xmpCanary}"/></rdf:RDF>`)));
  const profile = linearRgbProfile();
  const chunks = [icc(1, 2, profile.subarray(0, 170)), icc(2, 2, profile.subarray(170))];
  const colored = insert(base, chunks[1], chunks[0]);
  const wrongProfile = Buffer.from(profile);
  wrongProfile.write('GRAY', 16);
  const supported = [
    ['00-plain.jpg', base],
    ['01-xmp.jpg', compound(base, darkMap)],
    ['02-xmp-little.jpg', compound(base, brightMap, { little: true })],
    ['03-iso.jpg', compound(base, darkMap, { useIso: true, useXmp: false })],
    ['04-dual.jpg', compound(base, brightMap, { useIso: true, before: 7, after: 3 })],
    ['05-private-metadata.jpg', rich],
    ['06-linear-icc.jpg', colored],
  ];
  const rejected = [
    ['unbound-trailer.jpg', compound(base, darkMap, { extraTail: true })],
    ['unmarked-padding.jpg', compound(base, darkMap, { before: 3, dirtyPadding: true })],
    ['directory-length.jpg', compound(base, darkMap, { wrongLength: true })],
    ['xmp-backward.jpg', compound(base, darkMap, { hdrBase: true })],
    ['iso-backward.jpg', compound(base, darkMap, { useIso: true, useXmp: false, hdrBase: true })],
    ['stereo-mpo.jpg', compound(base, darkMap, { secondaryType: 0x020002 })],
    ['nested-mpf.jpg', compound(base, darkMap, { nestedIndex: true })],
    ['missing-eoi.jpg', supported[1][1].subarray(0, -2)],
    ['unverified-second-jpeg.jpg', Buffer.concat([base, darkMap])],
    ['missing-gain-map.jpg', insert(base, xmp('hdr:Version="1.0"'))],
    ['missing-icc-part.jpg', insert(base, chunks[0])],
    ['duplicate-icc-part.jpg', insert(base, chunks[0], chunks[1], chunks[0])],
    ['conflicting-icc-count.jpg', insert(base, chunks[0], icc(2, 3, profile.subarray(170)))],
    ['non-rgb-icc.jpg', insert(base, icc(1, 1, wrongProfile))],
    ['invalid-icc-header.jpg', insert(base, icc(1, 1, profile.subarray(0, -4)))],
    ['icc-over-budget.jpg', insert(base, ...Array.from({ length: 18 }, (_, i) => icc(i + 1, 18, Buffer.alloc(60_000))))],
  ];
  for (const [name, bytes] of supported) await writeFile(path.join(project, 'input', name), bytes);
  for (const [name, bytes] of [supported[0], ...rejected]) await writeFile(path.join(project, 'mixed', name), bytes);
  const input = await node('directory', 'Input JPEGs', { folder: ['input'] });
  const mixed = await node('directory', 'Mixed JPEGs', { folder: ['mixed'] });
  const settings = mode => ({ cleanerOptionsSchemaVersion: 2, mode });
  const safe = await route(input, 'metadata-cleaner', 'safe', settings('safe'));
  const strict = await route(input, 'metadata-cleaner', 'strict', settings('uncompromising'));
  const blocked = await route(mixed, 'metadata-cleaner', 'blocked', settings('uncompromising'));
  const redacted = await route(input, 'content-redaction', 'redacted', {});
  const safeData = await node('dataset', 'Safe report');
  const strictData = await node('dataset', 'Uncompromising report');
  const inspect = await node('metadata', 'JPEG inspection');
  await wire(safe.producer, 'data', safeData, 'data');
  await wire(strict.producer, 'data', strictData, 'data');
  await wire(input, 'files', inspect, 'files');
  const warnings = [];
  for (const graph of [safe, strict]) {
    const preview = await request({ kind: 'metadataCleanerStatus', targetId: graph.producer });
    warnings.push(preview.plan.formats[0].warning);
    const result = await clean(graph.producer);
    assert.deepEqual([result.cleaned, result.failed], [supported.length, 0], JSON.stringify(result));
    assert.equal((await publish(graph)).value, supported.length);
  }
  for (const warning of warnings) {
    assert.match(warning, /EXIF orientation.*RGB ICC profiles are converted to sRGB.*alternate HDR rendition is lost/u);
  }
  const { cleaned, failed } = await clean(blocked.producer);
  assert.deepEqual([cleaned, failed], [1, rejected.length]);
  assert.equal((await publish(blocked)).error?.code, 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'blocked')), []);
  for (const nodeId of [safeData, strictData]) {
    const workbook = JSON.stringify(await request({ kind: 'datasetWorkbook', nodeId }));
    assert.equal([...workbook.matchAll(/The HDR gain map and alternate HDR rendition were excluded/g)].length, 4);
    assert(workbook.includes('Embedded RGB profile converted to sRGB pixels'));
    assert(workbook.includes('Applied to the output pixels'));
    assert(!workbook.includes(canary) && !workbook.includes(xmpCanary) && !workbook.includes('PRIVATE_CAMERA_MAKERNOTE'));
    assert(!workbook.includes('01-xmp.jpg') && !workbook.includes('06-linear-icc.jpg'));
  }

  const basic = await request({ kind: 'runMetadata', request: { targetId: inspect, baseRevision: revision, operationId: randomUUID() } });
  const { files } = await request({ kind: 'metadataFiles', targetId: inspect, resultId: basic.id, offset: 0, limit: 12 });
  for (const [i, [name]] of supported.entries()) {
    const { asset } = files.find(({ asset }) => path.basename(asset.name) === name);
    const deep = await request({ kind: 'metadataDeep', targetId: inspect, resultId: basic.id, versionId: asset.versionId });
    const field = property => deep.structure.observations.find(item => item.group === 'JPEG' && item.property === property)?.value;
    assert.equal(deep.algorithm, 'forge.metadata.deep.v16');
    assert.equal(field('HDR gain map'), i >= 1 && i <= 4 ? true : undefined);
    if (i >= 1 && i <= 4) {
      assert.equal(field('XMP gain map'), i !== 3);
      assert.equal(field('ISO 21496-1 gain map'), i >= 3);
      assert(field('Gain-map JPEG bytes') > 0);
    }
    if (name === '05-private-metadata.jpg') {
      assert(deep.structure.artifacts.some(item => item.name === 'thumbnail.jpg' && item.sha256 === hash(darkMap)));
      assert.deepEqual(await request({ kind: 'metadataLocation', targetId: inspect, resultId: basic.id,
        versionId: asset.versionId }), { latitude: 45.5, longitude: -122.75 });
      assert(deep.structure.blocks.some(block => block.kind === 'APP1 XMP'));
    }
  }

  const publication = folder => path.join(project, folder, 'publication');
  const baseline = await readFile(path.join(publication('safe'), 'file-0001.png'));
  const decodeRgb = (demuxer, bytes, filters = []) => launch(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin',
    '-f', demuxer, '-i', 'pipe:0', ...filters, '-frames:v', '1', '-pix_fmt', 'rgb24', '-threads', '1', '-f', 'rawvideo', 'pipe:1'], bytes);
  const independentlyOriented = decodeRgb('mjpeg', unrotated, ['-vf', 'transpose=clock']);
  const pixels = decodeRgb('png_pipe', baseline);
  assert.equal(pixels.length, 32 * 48 * 3);
  for (let i = 0; i < pixels.length; ++i) assert(Math.abs(pixels[i] - independentlyOriented[i]) <= 2);
  const verify = (png, rgb) => JSON.parse(launch(executable, ['--verify-privacy-png', '32', '48', hash(rgb)], png));
  const names = await readdir(publication('safe'));
  assert.equal(names.length, supported.length);
  const coloredImage = await readFile(path.join(publication('safe'), 'file-0007.png'));
  const coloredPixels = decodeRgb('png_pipe', coloredImage);
  assert.equal(coloredPixels.length, pixels.length);
  const linearToSrgb = value => Math.round(255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055));
  const maxColorError = Math.max(...coloredPixels.map((value, index) => Math.abs(value - linearToSrgb(independentlyOriented[index] / 255))));
  assert(maxColorError <= 3, 'Independent sRGB reference delta ' + maxColorError);
  assert.notDeepEqual(coloredPixels, pixels);
  assert.equal(verify(coloredImage, coloredPixels).sha256, hash(coloredImage));
  for (const name of names) {
    for (const folder of ['safe', 'strict']) {
      const bytes = await readFile(path.join(publication(folder), name));
      assert.deepEqual(bytes, name === 'file-0007.png' ? coloredImage : baseline);
      for (const hidden of ['PRIVATE_', 'ICC_PROFILE', 'Exif\0\0', darkMap]) assert(!bytes.includes(hidden));
    }
  }
  assert.equal(verify(baseline, pixels).sha256, hash(baseline));

  const { files: sources } = await request({ kind: 'redactionInputs', targetId: redacted.producer });
  const region = { x0: 7, y0: 9, x1: 19, y1: 27 };
  const approved = [];
  const iccVersion = files.find(({ asset }) => path.basename(asset.name) === '06-linear-icc.jpg').asset.versionId;
  for (const { sourceVersion } of sources) {
    const selection = { targetId: redacted.producer, sourceVersion, regions: [region] };
    const review = await request({ kind: 'redactionPreview', ...selection });
    assert(review.contextReviewRequired);
    const approval = { kind: 'approveRedaction', ...selection, approvalToken: review.approvalToken };
    assert.equal((await raw(approval)).error?.code, 'REDACTION_CONTEXT_REVIEW_REQUIRED');
    await request({ ...approval, contextReviewed: true });
    const bytes = Buffer.from(review.png, 'base64');
    const masked = Buffer.from(sourceVersion === iccVersion ? coloredPixels : pixels);
    for (let row = region.y0; row < region.y1; ++row) masked.fill(0, (row * 32 + region.x0) * 3, (row * 32 + region.x1) * 3);
    assert.equal(verify(bytes, masked).sha256, hash(bytes));
    approved.push(bytes);
  }
  assert.equal((await request({ kind: 'runRedaction', targetId: redacted.producer, operationId: randomUUID() })).count, supported.length);
  assert.equal((await publish(redacted)).value, supported.length);
  for (const [i, name] of names.entries()) assert.deepEqual(await readFile(path.join(publication('redacted'), name)), approved[i]);
  for (const [name, bytes] of supported) assert.deepEqual(await readFile(path.join(project, 'input', name)), bytes);

  const external = process.env.FORGE_GAIN_MAP_REFERENCE;
  if (external) {
    const referenceNames = ['paris_exif_xmp_gainmap_bigendian.jpg', 'paris_exif_xmp_gainmap_littleendian.jpg', 'seine_sdr_gainmap_srgb.jpg'];
    for (const name of referenceNames) await writeFile(path.join(project, 'external', name), await readFile(path.join(external, name)));
    const corpus = await node('directory', 'Reference JPEGs', { folder: ['external'] });
    const graph = await route(corpus, 'metadata-cleaner', 'external-release', settings('uncompromising'));
    const result = await clean(graph.producer);
    assert.deepEqual([result.cleaned, result.failed], [referenceNames.length, 0], JSON.stringify(result));
    assert.equal((await publish(graph)).value, referenceNames.length);
  }
  console.log(JSON.stringify({ outcome: 'PASS', installed: Boolean(bin), run, supported: supported.map(([name]) => name),
    rejected: rejected.map(([name]) => name), referenceCorpus: Boolean(external), verifiedSdrOrientation: true,
    gainMapChangesDoNotChangeSdrOutput: true, approvedRedactionAndSaverSameBytes: true, blockedMixedBatch: true,
    privateJpegMetadataExcluded: true, iccConvertedInBothModes: true, maxSrgbDeltaFromIndependentReference: maxColorError }));
} finally {
  core.close();
}
