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
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources/bin/forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
const ffmpeg = slot ? path.join(slot, 'resources/bin/metadata-tools/ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
assert(executable && ffmpeg, 'Use the exact Core and pinned FFmpeg');

const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'inspector-thumbnail-forensic-'));
const title = 'EXIF thumbnail appearance';
const project = path.join(run, title);
const sha = data => createHash('sha256').update(data).digest('hex');
const join = (...parts) => Buffer.concat(parts.map(value => Buffer.isBuffer(value) ? value : Buffer.from(value)));
const u16 = value => { const out = Buffer.alloc(2); out.writeUInt16LE(value); return out; };
const u32 = value => { const out = Buffer.alloc(4); out.writeUInt32LE(value); return out; };
const be = value => { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; };
const jpg = (width, height, extra = '') => execFileSync(nativeToolPath(ffmpeg),
  ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=0x4b8cc1:s=' + width + 'x' + height + extra,
    '-frames:v', '1', '-threads', '1', '-pix_fmt', 'yuvj444p', '-q:v', '2', '-f', 'mjpeg', 'pipe:1'],
  { windowsHide: true });
const primary = jpg(96, 64);
const similar = jpg(48, 32);
const changed = jpg(48, 32, ',drawbox=x=3:y=3:w=38:h=21:color=0xec5618:t=fill');
const differentAspect = jpg(32, 32, ',drawbox=x=2:y=2:w=27:h=26:color=0xec5618:t=fill');

function exif(thumbnail, orientation) {
  const tags = [[0x0103, 3, 6]];
  if (orientation !== undefined) tags.push([0x0112, 3, orientation]);
  const pointer = 14, count = tags.length + 2;
  const offset = pointer + 2 + count * 12 + 4;
  tags.push([0x0201, 4, offset], [0x0202, 4, thumbnail.length]);
  return join('II', u16(42), u32(8), u16(0), u32(pointer), u16(count), ...tags.map(([tag, type, value]) =>
    join(u16(tag), u16(type), u32(1), u32(value))), u32(0), thumbnail);
}
function jpegWith(...tiff) {
  return join(primary.subarray(0, 2), ...tiff.map(exif => {
    const segment = join('Exif\0\0', exif);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(segment.length + 2);
    return join([0xff, 0xe1], length, segment);
  }), primary.subarray(2));
}
const pngChunk = (name, content) => join(be(content.length), name, content, be(crc32(join(name, content))));
const pngHeader = pngChunk('IHDR', join(be(96), be(64), [8, 2, 0, 0, 0]));
const pngRow = join([0], ...Array.from({ length: 96 }, () => [75, 140, 193]));
const pngData = pngChunk('IDAT', deflateSync(join(...Array(64).fill(pngRow))));
const pngWith = tiff => join(Buffer.from('89504e470d0a1a0a', 'hex'), pngHeader, pngChunk('eXIf', tiff), pngData, pngChunk('IEND', Buffer.alloc(0)));
const badThumbnail = Buffer.from(changed);
badThumbnail[0] = 11;
const fixtures = {
  'same.jpg': jpegWith(exif(similar)),
  'different.jpg': jpegWith(exif(changed)),
  'not-present.jpg': primary,
  'undecodable.jpg': jpegWith(exif(badThumbnail)),
  'orientation.jpg': jpegWith(exif(changed, 6)),
  'aspect.jpg': jpegWith(exif(differentAspect)),
  'ambiguous.jpg': jpegWith(exif(similar), exif(changed)),
  'different.png': pngWith(exif(changed)),
  'same.png': pngWith(exif(similar)),
};

process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'disabled-exiftool');
const core = new CoreClient(executable);
try {
  const request = async (kind, values = {}) => {
    const reply = await core.request({ kind, ...values });
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  await request('createIn', { parent: run, title });
  for (const [name, data] of Object.entries(fixtures)) await writeFile(path.join(project, name), data);
  let { revision } = await request('view');
  const apply = async change => {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  };
  const portal = async kind => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x: 0, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  };
  const directory = await portal('directory'), targetId = await portal('metadata');
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' },
    target: { nodeId: targetId, portId: 'files' } });
  const { id: resultId } = await request('runMetadata', { request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const { files } = await request('metadataFiles', { targetId, resultId, offset: 0, limit: 100 });
  const select = name => ({ targetId, resultId, versionId: files.find(row => row.asset.name === name).asset.versionId });
  const reports = {};
  for (const [name, bytes] of Object.entries(fixtures)) {
    const report = reports[name] = await request('metadataForensic', select(name));
    assert.equal(report.algorithm, 'forge.metadata.forensic.v9', name);
    assert.equal(report.fileSha256, sha(bytes), name);
    assert.deepEqual(await readFile(path.join(project, name)), bytes, name);
    const match = report.findings.find(row => row.code === 'alternateThumbnailAppearance');
    const check = report.checks.find(row => row.name === 'EXIF thumbnail appearance');
    if (name.startsWith('different.')) {
      assert.equal(check?.status, 'complete', name);
      assert.equal(match?.confidence, 'hypothesis', name);
      assert.deepEqual(match.evidence.thumbnailDimensions, [48, 32]);
      assert.deepEqual(match.evidence.primaryDimensions, [96, 64]);
      assert.equal(match.evidence.thumbnailSha256, sha(changed));
      assert.deepEqual(bytes.subarray(match.evidence.thumbnailOffset, match.evidence.thumbnailOffset + match.evidence.thumbnailBytes), changed);
      assert(match.evidence.comparison.changedSamples > 64);
      const selection = { ...select(name), fileSha256: report.fileSha256 };
      const before = await request('metadataComparisonPreview', { ...selection, side: { kind: 'thumbnail', id: sha(changed) } });
      const after = await request('metadataComparisonPreview', { ...selection, side: { kind: 'current' } });
      assert.equal(before.kind, 'image');
      assert.equal(after.kind, 'image');
      assert.notEqual(sha(Buffer.from(before.png)), sha(Buffer.from(after.png)));
      assert(!(await core.request({ kind: 'metadataComparisonPreview',
        ...selection, side: { kind: 'thumbnail', id: '0'.repeat(64) } })).ok);
    } else {
      assert(!match, name);
      assert.equal(check?.status, /^(same|not-present)\./.test(name) ? 'complete' : 'partial', name);
    }
  }
  const reportFile = path.join(run, 'private-forensic.json');
  const stored = { ...select('different.jpg'), reportKind: 'forensic' };
  await writeFile(reportFile, JSON.stringify(reports['different.jpg']));
  await request('metadataReport', { ...stored, staged: reportFile });
  const publicReport = await request('metadataPublicReport', stored);
  const publicJson = JSON.stringify(publicReport);
  for (const secret of [sha(changed), 'thumbnailOffset', 'different.jpg', 'meanRgbDeltaPerMille']) {
    assert(!publicJson.includes(secret), secret);
  }
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({ reports, publicReport }, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, cases: Object.keys(fixtures).length, exactThumbnailSpans: true,
    preservedSources: true, publicProjectionPrivateFieldsExcluded: true, privateComparisonPreview: true,
    coreSha256: sha(await readFile(executable)) }));
} finally {
  await core.close();
}
