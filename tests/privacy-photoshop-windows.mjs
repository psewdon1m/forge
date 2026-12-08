import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { readRasterSequence } from '../apps/desktop/privacy-raster-sequence.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const executable = installation
  ? path.join(installation, 'slots', active.slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact installed or dev Core');

const hiddenLayer = 'PRIVATE_SMART_OBJECT_ORIGINAL';
const width = 3;
const height = 2;
const stored = [[9, 56, 71, 0], [255, 127, 127, 128], [44, 50, 61, 255],
  [254, 255, 254, 1], [200, 160, 100, 180], [91, 19, 81, 0]];
const expected = Buffer.from(stored.flatMap(([r, g, b, a]) => a === 0 ? [255, 255, 255] : [r, g, b]));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const n16 = n => { const bytes = Buffer.alloc(2); bytes.writeUInt16BE(n); return bytes; };
const n32 = n => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes; };
const n64 = n => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64BE(BigInt(n)); return bytes; };
const section = (content, length = n32) => Buffer.concat([length(content.length), content]);
const resource = (id, content) => Buffer.concat([Buffer.from('8BIM'), n16(id), Buffer.alloc(2),
  section(content), Buffer.alloc(content.length % 2)]);

function photoshop({ large = false, compression = 0, hidden = false, negative = true, alphaIds = [0],
  hasMerged = true, badMatte = false, channelCount = 4 } = {}) {
  const length = large ? n64 : n32;
  const header = Buffer.concat([Buffer.from('8BPS'), n16(large ? 2 : 1), Buffer.alloc(6), n16(channelCount),
    n32(height), n32(width), n16(8), n16(3)]);
  const resources = Buffer.concat([
    resource(1057, Buffer.concat([n32(1), Buffer.from([Number(hasMerged)]), Buffer.alloc(8), n32(1)])),
    ...alphaIds.map(id => resource(1053, n32(id))),
  ]);
  const extra = Buffer.concat([n32(0), n32(0), Buffer.from([0, 0, 0, 0])]);
  const channelData = Buffer.concat([n16(0), Buffer.alloc(width * height)]);
  const layer = Buffer.concat([n16(negative ? 0xffff : 1), n32(0), n32(0), n32(height), n32(width), n16(3),
    ...[0, 1, 2].flatMap(id => [n16(id), length(channelData.length)]), Buffer.from('8BIMnorm'),
    Buffer.from([255, 0, 2, 0]), section(extra), channelData, channelData, channelData]);
  const layers = Buffer.concat([section(layer, length), n32(0),
    Buffer.from('8BIMlnk2'), section(Buffer.from(hiddenLayer), length),
    Buffer.alloc((4 - hiddenLayer.length % 4) % 4)]);
  const pixels = stored.map(([r, g, b, a], i) => a === 0 && hidden ? [22, 13, 7, 0]
    : i === 1 && badMatte ? [79, g, b, a] : [r, g, b, a]);
  const samples = Buffer.from(Array.from({ length: channelCount }, (_, channel) =>
    pixels.map(pixel => pixel[channel] ?? 255)).flat());
  const rows = Array.from({ length: channelCount * height }, (_, i) => samples.subarray(i * width, (i + 1) * width));
  let encoded = samples;
  if (compression === 1) {
    const packs = rows.map(row => Buffer.from([width - 1, ...row]));
    encoded = Buffer.concat([...packs.map(row => (large ? n32 : n16)(row.length)), ...packs]);
  } else if (compression === 2 || compression === 3) {
    encoded = deflateSync(compression === 3 ? Buffer.concat(rows.map(row =>
      Buffer.from(row.map((value, i) => i === 0 ? value : value - row[i - 1])))) : samples);
  }
  return Buffer.concat([header, n32(0), section(resources), section(layers, length), n16(compression), encoded]);
}

function raster(file, input) {
  const kind = path.extname(file).slice(1);
  const result = spawnSync(executable, ['--render-privacy-raster', kind], { input, timeout: 25_000,
    maxBuffer: 12 * 1024 * 1024, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  assert([0, 1, 2].includes(result.stdout.at(-1)), file);
  return result.stdout;
}

const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-photoshop-'));
const title = 'Photoshop composite qualification';
const project = path.join(run, title);
const core = new CoreClient(executable);
let revision;

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function portal(type, label, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x: 0, y: 0 }, content: {
    kind: 'portal', typeId: 'forge.' + type, plainId: randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload),
  } } });
  return id;
}
const wire = (nodeId, portId, targetId, input) => apply({ kind: 'connect', id: randomUUID(),
  source: { nodeId, portId }, target: { nodeId: targetId, portId: input } });
const publish = (targetId, folder) => core.request({ kind: 'publishVerifiedExport', targetId, baseRevision: revision,
  destination: path.join(project, folder), operationId: randomUUID() });

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  await Promise.all(['good', 'refused', 'safe', 'uncompromising', 'blocked', 'mask-source', 'masked']
    .map(name => mkdir(path.join(project, name))));
  const known = new Map();
  for (const large of [false, true]) {
    for (const compression of [0, 1, 2, 3]) {
      const name = `0${known.size + 1}-rgba${compression}.ps${large ? 'b' : 'd'}`;
      const bytes = photoshop({ large, compression });
      const verified = raster(name, bytes);
      assert.equal(verified.at(-1), 0, name);
      const [page] = readRasterSequence(verified.subarray(0, -1)).pages;
      assert.deepEqual([page.width, page.height, page.pixels], [width, height, expected], name);
      assert.deepEqual(raster(name, photoshop({ large, compression, hidden: true })), verified, name);
      known.set(name, { bytes, pixels: hash(expected) });
    }
  }
  const reference = process.env.FORGE_TEST_PHOTOSHOP_REFERENCE;
  if (reference) {
    const manifest = JSON.parse(await readFile(path.join(reference, 'reference-pixels.json'), 'utf8'));
    for (const [i, item] of manifest.entries()) {
      assert(/^[a-zA-Z0-9-]+\.ps[bd]$/.test(item.file));
      const bytes = await readFile(path.join(reference, item.file));
      assert.equal(hash(bytes), item.sha256, item.file);
      const decoded = raster(item.file, bytes);
      assert.equal(decoded.at(-1), 0, item.file);
      const page = readRasterSequence(decoded.subarray(0, -1)).pages[0];
      assert.equal(hash(page.pixels), item.pixels, item.file);
      known.set(`1${i}-${item.file}`, { bytes, pixels: item.pixels });
    }
  }
  for (const [name, { bytes }] of known) await writeFile(path.join(project, 'good', name), bytes);

  const refused = [
    photoshop({ negative: false }), photoshop({ alphaIds: [1] }), photoshop({ alphaIds: [0, 0] }),
    photoshop({ badMatte: true }), photoshop({ hasMerged: false }), photoshop({ channelCount: 5 }),
    photoshop({ compression: 2 }).subarray(0, -1),
  ];
  for (const [i, bytes] of refused.entries()) {
    const name = `0${i + 1}-ambiguous.psd`;
    assert.equal(raster(name, bytes).at(-1), 2, name);
    await writeFile(path.join(project, 'refused', name), bytes);
  }
  await writeFile(path.join(project, 'refused', '00-valid.psd'), photoshop());

  const policy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
    policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
  async function route(mode, folder, destination) {
    const input = await portal('directory', 'Photoshop sources', { folder: [folder] });
    const cleaner = await portal('metadata-cleaner', 'Clean Photoshop', { config: { cleanerOptionsSchemaVersion: 2, mode } });
    const saver = await portal('saver', 'Verified release', { config: { ...policy, folder: destination } });
    await wire(input, 'files', cleaner, 'files');
    await wire(cleaner, 'files', saver, 'files');
    await wire(cleaner, 'signal', saver, 'trigger');
    return { cleaner, saver };
  }
  const published = [];
  for (const mode of ['safe', 'uncompromising']) {
    const { cleaner, saver } = await route(mode, 'good', mode);
    const result = await request({ kind: 'runMetadataCleaner', targetId: cleaner, operationId: randomUUID() });
    assert.deepEqual([result.total, result.cleaned, result.failed], [known.size, known.size, 0]);
    assert.deepEqual(await publish(saver, mode), { ok: true, value: known.size });
    const directory = path.join(project, mode, 'publication');
    const files = (await readdir(directory)).sort();
    assert.equal(files.length, known.size);
    const digests = [];
    for (const [i, { pixels }] of [...known.values()].entries()) {
      assert.equal(files[i], 'file-' + String(i + 1).padStart(4, '0') + '.png');
      const bytes = await readFile(path.join(directory, files[i]));
      assert(!bytes.includes(hiddenLayer) && !bytes.includes('8BPS') && !bytes.includes('8BIMlnk2'));
      assert.equal(bytes[25], 2, 'The PNG has exactly three color channels');
      const packet = raster(files[i], bytes);
      assert.equal(packet.at(-1), 0, files[i]);
      assert.equal(hash(readRasterSequence(packet.subarray(0, -1)).pages[0].pixels), pixels, files[i]);
      digests.push(hash(bytes));
    }
    published.push(digests);
  }
  assert.deepEqual(published[0], published[1]);
  const blocked = await route('uncompromising', 'refused', 'blocked');
  const partial = await request({ kind: 'runMetadataCleaner', targetId: blocked.cleaner, operationId: randomUUID() });
  assert.deepEqual([partial.total, partial.cleaned, partial.failed], [refused.length + 1, 1, refused.length]);
  assert.equal((await publish(blocked.saver, 'blocked')).error?.code, 'RELEASE_GATE_REJECTED');
  assert.deepEqual(await readdir(path.join(project, 'blocked')), []);
  for (const [name, { bytes }] of known) assert.deepEqual(await readFile(path.join(project, 'good', name)), bytes);

  const maskingSource = path.join(project, 'mask-source', 'transparent.psd');
  const original = photoshop();
  await writeFile(maskingSource, original);
  const directory = await portal('directory', 'Photoshop to redact', { folder: ['mask-source'] });
  const redaction = await portal('content-redaction', 'Redact Photoshop');
  const saver = await portal('saver', 'Verified Photoshop mask', { config: { ...policy, folder: 'masked' } });
  await wire(directory, 'files', redaction, 'files');
  await wire(redaction, 'files', saver, 'files');
  const { files: [{ sourceVersion }] } = await request({ kind: 'redactionInputs', targetId: redaction });
  const regions = [{ x0: 1, y0: 0, x1: 2, y1: 1 }];
  const masked = Buffer.from(expected);
  masked.fill(0, 3, 6);
  const preview = await request({ kind: 'redactionPreview', targetId: redaction, sourceVersion, regions });
  const previewBytes = Buffer.from(preview.png, 'base64');
  const packet = raster('preview.png', previewBytes);
  assert.equal(packet.at(-1), 0);
  assert.deepEqual(readRasterSequence(packet.subarray(0, -1)).pages[0].pixels, masked);
  await request({ kind: 'approveRedaction', targetId: redaction, sourceVersion, regions, approvalToken: preview.approvalToken });
  assert.equal((await request({ kind: 'runRedaction', targetId: redaction, operationId: randomUUID() })).count, 1);
  assert.deepEqual(await publish(saver, 'masked'), { ok: true, value: 1 });
  assert.deepEqual(await readFile(path.join(project, 'masked', 'publication', 'file-0001.png')), previewBytes);
  assert.deepEqual(await readFile(maskingSource), original);

  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(installation), publishedPerMode: known.size,
    independentlyDecodedFiles: known.size - 8, falseAlphaOrBadCompositeRefused: refused.length,
    compressionFormats: ['raw', 'PackBits', 'ZIP', 'ZIP with prediction'], hiddenRgbDoesNotAffectPng: true,
    embeddedLayerContentExcluded: true, equalSafeAndUncompromising: true, originalsPreserved: true, partialPublicationBlocked: true,
    redactionMatchesApprovedPhotoshopPixels: true }));
} finally { core.close(); }
