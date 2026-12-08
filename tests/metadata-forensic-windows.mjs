import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'fi-forensic-'));
const project = path.join(run, 'Forensic qualification');
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
const ffmpeg = process.env.FORGE_MEDIA_FFMPEG;
const exiftool = process.env.FORGE_METADATA_EXIFTOOL;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function invoke(program, args) {
  execFileSync(program, args, { windowsHide: true, stdio: 'pipe' });
}

function pdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [] /Count 0 >>',
  ];
  let text = '%PDF-1.4\n';
  const rows = ['0000000000 65535 f \n'];
  for (const [index, object] of objects.entries()) {
    rows.push(String(text.length).padStart(10, '0') + ' 00000 n \n');
    text += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const initial = text.length;
  text += 'xref\n0 3\n' + rows.join('') + 'trailer\n<< /Root 1 0 R /Size 3 >>\nstartxref\n' + initial + '\n%%EOF\n';
  const oldBytes = Buffer.from(text);
  const added = text.length;
  text += '3 0 obj\n<< /Producer (Forge test) >>\nendobj\n';
  const next = text.length;
  text += 'xref\n3 1\n' + String(added).padStart(10, '0') +
    ' 00000 n \ntrailer\n<< /Root 1 0 R /Size 4 /Info 3 0 R /Prev ' + initial +
    ' >>\nstartxref\n' + next + '\n%%EOF\n';
  return { oldBytes, bytes: Buffer.from(text), xref: [next, initial] };
}

function pngChunk(type, data) {
  const chunk = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]);
  chunk.writeUInt32BE(data.length);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}

try {
  await request({ kind: 'createIn', parent: run, title: 'Forensic qualification' });
  const png = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
  const document = pdf();
  const gap = Buffer.from('\0tail\0');
  const fake = Buffer.from('89504e470d0a1a0a0000000d4948445200', 'hex');
  const combined = Buffer.concat([png, gap, fake, document.oldBytes]);
  const tailTwo = Buffer.concat([png, Buffer.from('\0else\0'), fake, document.oldBytes]);
  const capsule = pngChunk('caBX', Buffer.from('fixture marker only'));
  const fixtures = {
    'with-tail.png': combined,
    'other-tail.png': tailTwo,
    'with-tail-copy.png': combined,
    'unmodified.png': png,
    'mislabeled.jpg': png,
    'truncated.png': png.subarray(0, -6),
    'limit.png': Buffer.concat([png, Buffer.alloc(4 * 1024 * 1024 + 1), document.oldBytes]),
    'credentials.png': Buffer.concat([png.subarray(0, -12), capsule, png.subarray(-12)]),
    'revisions.pdf': document.bytes,
  };
  if (ffmpeg && exiftool) {
    const pattern = path.join(run, 'pattern.png');
    const altered = path.join(project, 'resized.png');
    const reflected = path.join(project, 'reflected.png');
    const tagged = path.join(project, 'tagged.jpg');
    await writeFile(pattern, png);
    invoke(ffmpeg, ['-v', 'error', '-i', pattern, '-vf', 'scale=240:-2:flags=lanczos', '-frames:v', '1', '-threads', '1', altered]);
    invoke(ffmpeg, ['-v', 'error', '-i', pattern, '-vf', 'hflip', '-frames:v', '1', '-threads', '1', reflected]);
    invoke(ffmpeg, ['-v', 'error', '-i', pattern, '-frames:v', '1', '-pix_fmt', 'yuvj444p', '-q:v', '2', '-threads', '1', tagged]);
    invoke(exiftool, ['-overwrite_original', '-EXIF:Artist=Camera author', '-XMP-dc:Creator=Catalogue author',
      '-EXIF:Make=Device A', '-XMP-tiff:Make=Device B', '-EXIF:DateTimeOriginal=2020:01:02 03:04:05',
      '-XMP-exif:DateTimeOriginal=2020:01:02 04:04:05',
      '-XMP-dc:Description=https://example.test/private', tagged]);
  }
  if (process.env.FORGE_METADATA_7Z) {
    const archived = path.join(run, 'fixture.zip');
    const child = path.join(run, 'child.txt');
    await writeFile(child, 'zip overlay fixture');
    invoke(process.env.FORGE_METADATA_7Z, ['a', '-tzip', archived, child]);
    const zip = await readFile(archived);
    fixtures['archive-tail.zip'] = Buffer.concat([zip, png]);
    fixtures['archive-clean.zip'] = zip;
  }
  if (process.env.FORGE_FORENSIC_SIGNED_PE) {
    const signed = await readFile(process.env.FORGE_FORENSIC_SIGNED_PE);
    const altered = Buffer.from(signed);
    altered[0x48] ^= 0x01;
    fixtures['signed.exe'] = signed;
    fixtures['altered.exe'] = altered;
  }
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));

  let revision = (await request({ kind: 'view' })).revision;
  const apply = async change => {
    await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } });
    revision++;
  };
  async function portal(name) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: name, position: { x: 0, y: 0 },
      content: { kind: 'portal', typeId: 'forge.' + name, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
    return id;
  }
  const directory = await portal('directory'), targetId = await portal('metadata'), dataset = await portal('dataset');
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: targetId, portId: 'metadata' }, target: { nodeId: dataset, portId: 'data' } });
  const summary = await request({ kind: 'runMetadata', request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const before = await request({ kind: 'datasetWorkbook', nodeId: dataset });
  const beforeRevision = (await request({ kind: 'view' })).revision;
  const { files } = await request({ kind: 'metadataFiles', targetId, resultId: summary.id, offset: 0, limit: 100 });
  const selection = name => {
    const file = files.find(file => file.asset.name === name);
    assert(file, name);
    return { targetId, resultId: summary.id, versionId: file.asset.versionId };
  };
  const reports = {};
  async function scan(name) {
    const report = await request({ kind: 'metadataForensic', ...selection(name) });
    assert.equal(report.algorithm, 'forge.metadata.forensic.v1');
    reports[name] = report;
    return report;
  }
  const analyzed = await scan('with-tail.png');
  assert.equal(analyzed.fileSha256, hash(combined));
  const tail = analyzed.findings.find(item => item.code === 'trailingData');
  assert.deepEqual(tail.evidence, { offset: png.length, bytes: combined.length - png.length,
    sha256: hash(combined.subarray(png.length)), allZero: false });
  assert(analyzed.findings.some(item => item.code === 'exactDuplicate' && item.evidence.name === 'with-tail-copy.png'));
  assert.equal(analyzed.recovered.length, 1, 'the truncated PNG header must not become a resource');
  const [resource] = analyzed.recovered;
  assert.equal(resource.sha256, hash(document.oldBytes.subarray(0, -1)));
  assert.equal(resource.offset, png.length + gap.length + fake.length);
  const destination = path.join(run, 'export.pdf');
  const exportRequest = { kind: 'metadataExportRecovered', ...selection('with-tail.png'), resourceId: resource.id, destination };
  await request(exportRequest);
  assert.deepEqual(await readFile(destination), document.oldBytes.subarray(0, -1));
  assert.equal((await core.request(exportRequest)).ok, false);
  assert.equal((await core.request({ ...exportRequest, ...selection('other-tail.png'), destination: path.join(run, 'cross.pdf') })).ok, false);
  assert.equal((await core.request({ ...exportRequest, ...selection('with-tail-copy.png'),
    destination: path.join(run, 'cross-version.pdf') })).ok, false);
  assert.equal((await scan('unmodified.png')).findings.some(item => item.code === 'trailingData'), false);
  assert((await scan('mislabeled.jpg')).findings.some(item => item.code === 'signatureMismatch'));
  assert.equal((await scan('truncated.png')).checks.find(check => check.name === 'Logical file end').status, 'partial');
  const limited = await scan('limit.png');
  assert.equal(limited.checks.find(check => check.name === 'Residual resource scan').status, 'limit');
  assert.equal(limited.recovered.length, 0);
  const revisionReport = await scan('revisions.pdf');
  const chain = revisionReport.findings.find(item => item.code === 'pdfRevisionChain');
  assert.deepEqual(chain.evidence.revisions.map(revision => revision.xrefOffset), document.xref);
  assert.equal(revisionReport.findings.some(item => item.code === 'trailingData'), false);
  const [prior] = revisionReport.recovered;
  assert.equal(prior.sha256, hash(document.oldBytes));
  const previousPdf = path.join(run, 'previous-revision.pdf');
  await request({ kind: 'metadataExportRecovered', ...selection('revisions.pdf'),
    resourceId: prior.id, destination: previousPdf });
  assert.deepEqual(await readFile(previousPdf), document.oldBytes);
  const credentials = await scan('credentials.png');
  assert(credentials.findings.some(item => item.code === 'credentialsMarker' &&
    item.confidence === 'observed' && item.evidence.verification === 'unverified'));
  if (process.env.FORGE_METADATA_7Z) {
    const clean = await scan('archive-clean.zip');
    assert.equal(clean.findings.some(item => item.code === 'trailingData'), false);
    const archive = await scan('archive-tail.zip');
    assert(archive.findings.some(item => item.code === 'trailingData'));
    assert.equal(archive.recovered[0].sha256, hash(png));
  }
  if (ffmpeg && exiftool) {
    const tagged = await scan('tagged.jpg');
    assert(tagged.findings.some(item => item.code === 'jpegQuantization' && item.confidence === 'computed'));
    assert(tagged.findings.some(item => item.title === 'Recorded authorship differs' && item.confidence === 'recorded'));
    assert(tagged.findings.some(item => item.title === 'Recorded camera make differs'));
    const captureTime = tagged.findings.find(item => item.title === 'Recorded capture time differs');
    assert.equal(captureTime?.code, 'metadataConflict');
    assert.equal(captureTime.confidence, 'recorded');
    assert.equal(captureTime.source, 'ExifTool group-qualified tags');
    assert.deepEqual(captureTime.evidence.readings.map(({ key, value }) => [
      key.split(':')[0], key.split(':').at(-1), value,
    ]), [
      ['ExifIFD', 'DateTimeOriginal', '2020:01:02 03:04:05'],
      ['XMP-exif', 'DateTimeOriginal', '2020:01:02 04:04:05'],
    ]);
    assert(!JSON.stringify(tagged).includes('example.test'));
    const resized = await scan('resized.png');
    assert(resized.findings.some(item => item.code === 'visuallySimilar' &&
      item.confidence === 'hypothesis' && item.evidence.name === 'unmodified.png'));
    assert(!resized.findings.some(item => item.code === 'visuallySimilar' &&
      item.evidence.name === 'reflected.png'));
  }
  if (process.env.FORGE_FORENSIC_SIGNED_PE) {
    const signed = await scan('signed.exe');
    assert(signed.findings.some(item => item.code === 'peCertificateTable'));
    assert(signed.findings.some(item => item.code === 'authenticode' && item.confidence === 'verified'));
    assert((await scan('altered.exe')).findings.some(item => item.code === 'authenticode' &&
      item.confidence === 'observed' && item.evidence.status === 'Invalid file digest'));
  }
  assert.deepEqual(await request({ kind: 'datasetWorkbook', nodeId: dataset }), before);
  assert.equal((await request({ kind: 'view' })).revision, beforeRevision);
  assert.deepEqual(await readFile(path.join(project, 'with-tail.png')), combined);
  await writeFile(path.join(project, 'with-tail.png'), Buffer.alloc(combined.length));
  const afterChange = path.join(run, 'stale.pdf');
  assert.equal((await core.request({ ...exportRequest, destination: afterChange })).ok, false);
  await assert.rejects(stat(afterChange), { code: 'ENOENT' });
  await writeFile(path.join(run, 'reports.json'), JSON.stringify(reports, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, scenarios: Object.keys(reports), stableData: true }));
} finally {
  core.close();
}
