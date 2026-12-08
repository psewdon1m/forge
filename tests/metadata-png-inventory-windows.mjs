import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const bin = active && path.join(installation, 'slots', active.slot, 'resources', 'bin');
const executable = bin ? path.join(bin, 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
const ffmpeg = bin ? path.join(bin, 'metadata-tools', 'ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
assert(executable && ffmpeg, 'Select the exact Windows candidate or dev Core and FFmpeg');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'inspector-png-'));
const title = 'PNG inventory qualification';
const project = path.join(run, title);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const xmp = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/">PRIVATE_PNG_XMP_VALUE</x:xmpmeta>');
const keyword = Buffer.from('XML:com.adobe.xmp\0');

function chunk(kind, payload = Buffer.alloc(0)) {
  const body = Buffer.concat([Buffer.from(kind, 'ascii'), payload]);
  const header = Buffer.alloc(4), checksum = Buffer.alloc(4);
  header.writeUInt32BE(payload.length);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([header, body, checksum]);
}

function xmpChunk(encoding, payload, method = 0) {
  const header = Buffer.from([encoding === 'raw' ? 0 : 1, method, 0, 0]);
  return chunk('iTXt', Buffer.concat([keyword, header, payload]));
}

function exifData(jpeg, { little = true, invalidOffset = false, unsupported = false, noThumbnail = false } = {}) {
  const tiff = Buffer.alloc(68);
  const short = (n, at) => little ? tiff.writeUInt16LE(n, at) : tiff.writeUInt16BE(n, at);
  const long = (n, at) => little ? tiff.writeUInt32LE(n, at) : tiff.writeUInt32BE(n, at);
  const entry = (at, tag, type, value) => {
    short(tag, at);
    short(type, at + 2);
    long(1, at + 4);
    if (type === 3) short(value, at + 8);
    else long(value, at + 8);
  };
  tiff.write(little ? 'II' : 'MM');
  short(42, 2);
  long(8, 4);
  short(1, 8);
  entry(10, 0x0100, 4, 8);
  if (noThumbnail) return tiff.subarray(0, 26);
  long(26, 22);
  short(3, 26);
  entry(28, 0x0103, 3, unsupported ? 1 : 6);
  entry(40, unsupported ? 0x0111 : 0x0201, 4, invalidOffset ? 0xffffffff : tiff.length);
  entry(52, unsupported ? 0x0117 : 0x0202, 4, jpeg.length);
  return Buffer.concat([tiff, jpeg]);
}

const profile = await readFile(path.join(process.env.SystemRoot, 'System32', 'spool', 'drivers', 'color', 'sRGB Color Space Profile.icm'));
const thumbnail = execFileSync(nativeToolPath(ffmpeg), ['-v', 'error', '-nostdin', '-f', 'lavfi',
  '-i', 'color=yellow:size=16x16', '-frames:v', '1', '-threads', '1', '-c:v', 'mjpeg', '-f', 'mjpeg', 'pipe:1'],
{ timeout: 30_000, windowsHide: true });
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const hdr = chunk('IHDR', Buffer.from('00000001000000010802000000', 'hex'));
const pixels = chunk('IDAT', deflateSync(Buffer.from([0, 34, 68, 102])));
const end = chunk('IEND');
const image = (...parts) => Buffer.concat([signature, hdr, ...parts, pixels, end]);
const trailing = Buffer.from('PRIVATE_TRAILING_PNG_VALUE');
const iccp = chunk('iCCP', Buffer.concat([Buffer.from('sRGB fixture\0\0'), deflateSync(profile)]));
const raw = xmpChunk('raw', xmp);
const zipped = xmpChunk('compressed', deflateSync(xmp));
const legacy = chunk('zTXt', Buffer.concat([keyword, Buffer.from([0]), deflateSync(xmp)]));
const exif = chunk('eXIf', exifData(thumbnail));
const unknown = chunk('vpAg', Buffer.concat([Buffer.from('PRIVATE_UNKNOWN_PNG_VALUE'), thumbnail]));
const wrongCrc = Buffer.from(raw);
wrongCrc[wrongCrc.length - 1] ^= 1;
const corruptProfile = Buffer.from(profile);
corruptProfile.writeUInt32BE(profile.length + 1);
const fixtures = {
  'inventory.png': image(iccp, raw, exif, unknown),
  'compressed.png': image(zipped, legacy, chunk('eXIf', exifData(thumbnail, { little: false }))),
  'opaque-critical.png': image(chunk('VpAg', thumbnail)),
  'invalid-crc.png': image(wrongCrc),
  'invalid-zlib.png': image(xmpChunk('compressed', Buffer.concat([deflateSync(xmp), Buffer.from([0])]))),
  'invalid-icc.png': image(chunk('iCCP', Buffer.concat([Buffer.from('Invalid\0\0'), deflateSync(corruptProfile)]))),
  'invalid-thumbnail.png': image(chunk('eXIf', exifData(thumbnail, { invalidOffset: true }))),
  'unhandled-thumbnail.png': image(chunk('eXIf', exifData(Buffer.alloc(6, 0x11), { unsupported: true }))),
  'exif-only.png': image(chunk('eXIf', exifData(thumbnail, { noThumbnail: true }))),
  'limited.png': image(xmpChunk('compressed', deflateSync(Buffer.alloc(4 * 1024 * 1024 + 1, 0x41)))),
  'trailing.png': Buffer.concat([image(), trailing]),
  'truncated.png': image().subarray(0, -3),
};

const core = new CoreClient(executable);
async function request(command) {
  const reply = await core.request(command);
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}
const status = ({ structure }, analyzer) => structure.coverage.find(value => value.file === 'root' && value.analyzer === analyzer)?.status;
const artifact = ({ structure }, name) => structure.artifacts.find(value => value.name === name);
const block = ({ structure }, kind) => structure.blocks.find(value => value.file === 'root' && value.kind === kind);
try {
  await request({ kind: 'createIn', parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  let revision = (await request({ kind: 'view' })).revision;
  const apply = async change => {
    await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } });
    revision++;
  };
  async function portal(kind) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x: 0, y: 0 },
      content: { kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
    return id;
  }
  const directory = await portal('directory'), targetId = await portal('metadata');
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  const result = await request({ kind: 'runMetadata', request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const { files } = await request({ kind: 'metadataFiles', targetId, resultId: result.id, offset: 0, limit: 100 });
  const selection = name => {
    const file = files.find(value => value.asset.name === name);
    assert(file, name);
    return { targetId, resultId: result.id, versionId: file.asset.versionId };
  };
  const reports = {};
  for (const [name, bytes] of Object.entries(fixtures)) {
    reports[name] = await request({ kind: 'metadataDeep', ...selection(name) });
    assert.equal(reports[name].fileSha256, sha(bytes), name);
  }

  const inventory = reports['inventory.png'];
  const extracted = [['metadata.xmp', xmp], ['profile.icc', profile], ['thumbnail.jpg', thumbnail]];
  for (const [name, bytes] of extracted) {
    const item = artifact(inventory, name);
    assert(item, 'missing embedded PNG resource ' + name);
    assert.deepEqual([item.status, item.bytes, item.sha256], ['complete', bytes.length, sha(bytes)]);
    assert(inventory.structure.relationships.some(link => link.from === 'root' && link.to === item.id && link.kind === 'contains'));
    const destination = path.join(run, 'export-' + name);
    await request({ kind: 'metadataExportArtifact', ...selection('inventory.png'), artifactId: item.id, destination });
    assert.deepEqual(await readFile(destination), bytes);
  }
  assert.equal(inventory.structure.artifacts.length, extracted.length);
  assert.equal(inventory.algorithm, 'forge.metadata.deep.v16');
  const metadata = 'PNG XMP, ICC and EXIF thumbnails';
  assert.equal(status(inventory, metadata), 'complete');
  assert.equal(status(inventory, 'PNG chunks'), 'partial');
  let offset = signature.length + hdr.length;
  for (const [kind, bytes] of [['iCCP ICC profile', iccp], ['iTXt XMP packet', raw],
    ['eXIf EXIF profile', exif], ['Unknown PNG ancillary chunk vpAg', unknown]]) {
    assert.deepEqual(block(inventory, kind), { file: 'root', kind, offset, bytes: bytes.length });
    if (bytes === exif) {
      assert.deepEqual(block(inventory, 'EXIF JPEG thumbnail'),
        { file: 'root', kind: 'EXIF JPEG thumbnail', offset: offset + 8 + 68, bytes: thumbnail.length });
    }
    offset += bytes.length;
  }
  assert(inventory.structure.diagnostics.some(item => item.status === 'unsupported' && item.message.includes('vpAg')));

  const compressed = reports['compressed.png'];
  assert.equal(status(compressed, 'PNG chunks'), 'complete');
  assert.equal(status(compressed, metadata), 'complete');
  for (const [name, data] of [['metadata.xmp', xmp], ['metadata-2.xmp', xmp], ['thumbnail.jpg', thumbnail]]) {
    assert.equal(artifact(compressed, name)?.sha256, sha(data), name);
  }
  assert.equal(status(reports['opaque-critical.png'], 'PNG chunks'), 'unsupported');
  assert(block(reports['opaque-critical.png'], 'Unknown PNG critical chunk VpAg'));
  assert.equal(reports['opaque-critical.png'].structure.artifacts.length, 0);
  assert.equal(status(reports['invalid-crc.png'], 'PNG chunks'), 'malformed');
  assert.equal(artifact(reports['invalid-crc.png'], 'metadata.xmp'), undefined);
  assert(reports['invalid-crc.png'].structure.diagnostics.some(item => item.message.includes('CRC')));
  for (const [file, name, expected] of [
    ['invalid-zlib.png', 'metadata.xmp', 'malformed'],
    ['invalid-icc.png', 'profile.icc', 'malformed'],
    ['invalid-thumbnail.png', 'thumbnail.jpg', 'malformed'],
    ['unhandled-thumbnail.png', 'thumbnail.jpg', 'unsupported'],
    ['limited.png', 'metadata.xmp', 'limit'],
  ]) {
    assert.equal(artifact(reports[file], name)?.status, expected, file);
    assert.equal(artifact(reports[file], name)?.sha256, null, file);
    assert.equal(status(reports[file], metadata), 'partial', file);
  }
  assert.equal(reports['exif-only.png'].structure.artifacts.length, 0);
  assert.equal(status(reports['exif-only.png'], metadata), 'complete');
  assert.equal(status(reports['trailing.png'], 'PNG chunks'), 'partial');
  assert.deepEqual(block(reports['trailing.png'], 'Trailing bytes'), {
    file: 'root', kind: 'Trailing bytes', offset: image().length, bytes: trailing.length,
  });
  assert.equal(status(reports['truncated.png'], 'PNG chunks'), 'malformed');
  const unsupported = artifact(reports['unhandled-thumbnail.png'], 'thumbnail.jpg');
  const rejectedExport = await core.request({ kind: 'metadataExportArtifact', ...selection('unhandled-thumbnail.png'),
    artifactId: unsupported.id, destination: path.join(run, 'unhandled.jpg') });
  assert.equal(rejectedExport.ok, false);
  for (const [name, bytes] of Object.entries(fixtures)) {
    assert.deepEqual(await readFile(path.join(project, name)), bytes, name);
  }

  const stored = { ...selection('inventory.png'), reportKind: 'deep' };
  const staged = path.join(run, 'private-stage.json');
  await writeFile(staged, JSON.stringify(inventory));
  await request({ kind: 'metadataReport', ...stored, staged });
  const projection = await request({ kind: 'metadataPublicReport', ...stored });
  const publicJson = JSON.stringify(projection);
  for (const secret of ['PRIVATE_PNG_XMP_VALUE', 'PRIVATE_UNKNOWN_PNG_VALUE', 'metadata.xmp',
    'thumbnail.jpg', 'profile.icc', 'vpAg', sha(xmp)]) {
    assert(!publicJson.includes(secret), secret);
  }
  const evidence = { core: executable, coreSha256: sha(await readFile(executable)), run, fixtures: Object.keys(fixtures),
    exactExportAndSourceHashes: true, projection, reports };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({ result: 'PASS', run, cases: evidence.fixtures, coreSha256: evidence.coreSha256 }));
} finally {
  core.close();
}
