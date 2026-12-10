import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const executable = active ? path.join(installation, 'slots', active.slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact Windows candidate or dev Core');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'inspector-source-'));
const project = path.join(run, 'Inspector source binding');
const core = new CoreClient(executable);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const prefixBytes = 64 * 1024;
const prefix = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
  chunk('IHDR', Buffer.from('00000001000000010802000000', 'hex')),
  chunk('tEXt', Buffer.concat([Buffer.from('Comment\0'), Buffer.alloc(prefixBytes, 0x41)]))]);

function chunk(kind, data = Buffer.alloc(0)) {
  const content = Buffer.concat([Buffer.from(kind), data]);
  const size = Buffer.alloc(4), sum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(content));
  return Buffer.concat([size, content, sum]);
}

function fixture(red, marker, embedded) {
  const xmp = chunk('iTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0'), Buffer.alloc(4),
    Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/">' + marker + '</x:xmpmeta>')]));
  return Buffer.concat([prefix, xmp, chunk('IDAT', deflateSync(Buffer.from([0, red, 40, 50]))), chunk('IEND'), embedded]);
}

async function request(kind, options = {}) {
  const reply = await core.request({ kind, ...options });
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}

const rejected = async (kind, options, code) => {
  const reply = await core.request({ kind, ...options });
  assert.equal(reply.ok, false, 'Expected rejection from ' + kind);
  if (code) assert.equal(reply.error?.code, code, JSON.stringify(reply.error));
};

async function apply(change) {
  return request('apply', { request: { baseRevision: (await request('view')).revision, operationId: randomUUID(), change } });
}

async function portal(typeId, name, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label: name, position: { x: 0, y: 0 },
    content: { kind: 'portal', typeId: 'forge.' + typeId, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload) } } });
  return id;
}

const wire = (nodeId, portId, targetId, input) =>
  apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: targetId, portId: input } });

async function inspect(targetId) {
  const result = await request('runMetadata', { request: { baseRevision: (await request('view')).revision,
    operationId: randomUUID(), targetId } });
  const { files: [file] } = await request('metadataFiles', { targetId, resultId: result.id, offset: 0, limit: 5 });
  return { targetId, resultId: result.id, versionId: file.asset.versionId };
}

async function store(selection) {
  const saved = {};
  for (const [reportKind, action] of [['deep', 'metadataDeep'], ['forensic', 'metadataForensic']]) {
    const report = await request(action, selection);
    assert.equal(report.resultId, selection.resultId);
    assert.equal(report.sourceVersionId, selection.versionId);
    const staged = path.join(run, randomUUID() + '.json');
    await writeFile(staged, JSON.stringify(report));
    const selected = { ...selection, reportKind };
    await request('metadataReport', { ...selected, staged });
    assert.deepEqual(await request('metadataReport', selected), report);
    const summary = await request('metadataPublicReport', selected);
    assert.equal(summary.kind, reportKind);
    const publicText = JSON.stringify(summary);
    assert(!publicText.includes(report.fileSha256));
    assert(!publicText.includes(selection.resultId));
    assert(!publicText.includes(selection.versionId));
    saved[reportKind] = { report, staged };
  }
  return saved;
}

async function replaceTail(file, bytes) {
  const before = await stat(file);
  const fd = await open(file, 'r+');
  try {
    const tail = bytes.subarray(prefixBytes);
    const { bytesWritten } = await fd.write(tail, 0, tail.length, prefixBytes);
    assert.equal(bytesWritten, tail.length);
  } finally {
    await fd.close();
  }
  await utimes(file, before.atime, before.mtime);
  const after = await stat(file);
  assert.equal(after.size, before.size);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtime.getTime(), before.mtime.getTime());
  assert.deepEqual(await readFile(file), bytes);
}

const external = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
const oldBytes = fixture(12, 'OLD_PRIVATE_XMP', external);
const newBytes = fixture(92, 'NEW_PRIVATE_XMP', external);
assert.equal(oldBytes.length, newBytes.length);
assert.deepEqual(oldBytes.subarray(0, prefixBytes), newBytes.subarray(0, prefixBytes));
assert.notEqual(sha(oldBytes), sha(newBytes));

try {
  await request('createIn', { parent: run, title: path.basename(project) });
  const inputs = path.join(project, 'inputs');
  await mkdir(inputs);
  const source = path.join(inputs, 'scan.png');
  await writeFile(source, oldBytes);
  const fixed = new Date('2024-03-05T12:00:00Z');
  await utimes(source, fixed, fixed);
  const directory = await portal('directory', 'Input', { folder: ['inputs'] });
  const target = await portal('metadata', 'Metadata Inspection');
  const dataset = await portal('dataset', 'Inspection Data');
  await wire(directory, 'files', target, 'files');
  await wire(target, 'metadata', dataset, 'data');
  const select = await inspect(target);
  const original = await store(select);
  const groups = async nodeId => (await request('datasetWorkbook', { nodeId })).workbook.sheets
    .flatMap(sheet => sheet.rows.map(row => row.cells[1]));
  assert((await groups(dataset)).includes('Deep'));
  assert((await groups(dataset)).includes('Forensic'));

  await replaceTail(source, newBytes);
  for (const [reportKind, action] of [['deep', 'metadataDeep'], ['forensic', 'metadataForensic']]) {
    await rejected(action, select, 'SOURCE_CHANGED');
    await rejected('metadataReport', { ...select, reportKind }, 'SOURCE_CHANGED');
    await rejected('metadataPublicReport', { ...select, reportKind }, 'SOURCE_CHANGED');
  }
  assert(!(await groups(dataset)).some(group => ['Deep', 'Forensic'].includes(group)));
  const current = await inspect(target);
  assert.notEqual(current.resultId, select.resultId);
  assert.notEqual(current.versionId, select.versionId);

  for (const [reportKind, { report, staged }] of Object.entries(original)) {
    await rejected('metadataReport', { ...current, reportKind, staged }, 'SOURCE_CHANGED');
    const wrongDigest = path.join(run, reportKind + '-wrong-digest.json');
    await writeFile(wrongDigest, JSON.stringify({ ...report, resultId: current.resultId, sourceVersionId: current.versionId }));
    await rejected('metadataReport', { ...current, reportKind, staged: wrongDigest }, 'SOURCE_CHANGED');
    assert.equal(await request('metadataReport', { ...current, reportKind }), null);
  }
  const updated = await store(current);
  for (const [reportKind, { report }] of Object.entries(updated)) {
    assert.equal(report.fileSha256, sha(newBytes));
    assert.equal(original[reportKind].report.fileSha256, sha(oldBytes));
    const previous = { ...current, reportKind, staged: original[reportKind].staged };
    await rejected('metadataReport', previous, 'SOURCE_CHANGED');
    assert.deepEqual(await request('metadataReport', { ...current, reportKind }), report);
  }
  const beforeXmp = original.deep.report.structure.artifacts.find(item => item.name === 'metadata.xmp');
  const afterXmp = updated.deep.report.structure.artifacts.find(item => item.name === 'metadata.xmp');
  assert.notEqual(beforeXmp.sha256, afterXmp.sha256);
  assert.notEqual(beforeXmp.id, afterXmp.id);
  await rejected('metadataExportArtifact', { ...current, artifactId: beforeXmp.id, destination: path.join(run, 'stale.xmp') });
  const exported = path.join(run, 'updated.xmp');
  await request('metadataExportArtifact', { ...current, artifactId: afterXmp.id, destination: exported });
  assert.equal(sha(await readFile(exported)), afterXmp.sha256);
  const beforeTail = original.forensic.report.recovered.find(item => item.sha256 === sha(external));
  const afterTail = updated.forensic.report.recovered.find(item => item.sha256 === sha(external));
  assert.notEqual(beforeTail.id, afterTail.id);
  await rejected('metadataExportRecovered', { ...current, resourceId: beforeTail.id, destination: path.join(run, 'stale.png') });
  const recovered = path.join(run, 'updated.png');
  await request('metadataExportRecovered', { ...current, resourceId: afterTail.id, destination: recovered });
  assert.deepEqual(await readFile(recovered), external);

  const history = await request('metadataHistory', { targetId: target });
  assert(history.some(item => item.summary.id === select.resultId));
  assert(history.some(item => item.summary.id === current.resultId));
  const oldPage = await request('metadataFiles', { targetId: target, resultId: select.resultId, offset: 0, limit: 5 });
  const currentPage = await request('metadataFiles', { targetId: target, resultId: current.resultId, offset: 0, limit: 5 });
  assert.deepEqual(oldPage.files.map(file => [file.asset.versionId, file.asset.sha256]), [[select.versionId, sha(oldBytes)]]);
  assert.deepEqual(currentPage.files.map(file => [file.asset.versionId, file.asset.sha256]), [[current.versionId, sha(newBytes)]]);
  await rejected('metadataPreview', select, 'SOURCE_CHANGED');
  assert((await groups(dataset)).includes('Deep') && (await groups(dataset)).includes('Forensic'));

  const managedSource = path.join(run, 'managed-original.png');
  await writeFile(managedSource, oldBytes);
  const imported = await request('importAssets', { request: { operationId: randomUUID(),
    baseRevision: (await request('view')).revision, position: { x: 120, y: 0 }, paths: [managedSource] } });
  const [managed] = imported.items;
  assert(managed.nodeId && managed.asset, JSON.stringify(imported));
  const managedTarget = await portal('metadata', 'Managed Inspection');
  const managedDataset = await portal('dataset', 'Managed Data');
  await wire(managed.nodeId, 'file', managedTarget, 'files');
  await wire(managedTarget, 'metadata', managedDataset, 'data');
  const blob = path.join(project, 'assets', 'asset-' + managed.asset.versionId + '.png');
  assert.deepEqual(await readFile(blob), oldBytes);
  await utimes(blob, fixed, fixed);
  const managedSelected = await inspect(managedTarget);
  const goodManaged = await store(managedSelected);
  assert((await groups(managedDataset)).includes('Deep') && (await groups(managedDataset)).includes('Forensic'));
  await replaceTail(blob, newBytes);
  for (const [reportKind, action] of [['deep', 'metadataDeep'], ['forensic', 'metadataForensic']]) {
    const selected = { ...managedSelected, reportKind };
    assert.equal(await request('metadataReport', selected), null);
    await rejected('metadataPublicReport', selected, 'METADATA_REPORT_REQUIRED');
    await rejected('metadataReport', { ...selected, staged: goodManaged[reportKind].staged }, 'ASSET_INTEGRITY');
    await rejected(action, managedSelected, 'ASSET_INTEGRITY');
  }
  assert(!(await groups(managedDataset)).some(group => ['Deep', 'Forensic'].includes(group)));
  await replaceTail(blob, oldBytes);
  assert.deepEqual(await readFile(managedSource), oldBytes);
  assert.equal(await request('metadataReport', { ...managedSelected, reportKind: 'deep' }), null);
  await store(managedSelected);
  assert((await groups(managedDataset)).includes('Deep') && (await groups(managedDataset)).includes('Forensic'));

  const limitedDir = path.join(project, 'limits');
  await mkdir(limitedDir);
  const limitedFile = await open(path.join(limitedDir, 'above-structure-limit.dat'), 'wx');
  try {
    await limitedFile.truncate(128 * 1024 * 1024 + 1);
  } finally {
    await limitedFile.close();
  }
  const limitedInput = await portal('directory', 'Large source', { folder: ['limits'] });
  const limitedTarget = await portal('metadata', 'Bounded Inspection');
  await wire(limitedInput, 'files', limitedTarget, 'files');
  const limited = await inspect(limitedTarget);
  const limitedReport = await request('metadataForensic', limited);
  assert.equal(limitedReport.fileSha256, null);
  assert(limitedReport.checks.some(item => item.name === 'Input' && item.status === 'limit'));
  assert.deepEqual(limitedReport.findings, []);
  const scope = { ...limited, reportKind: 'forensic' };
  const staged = path.join(run, 'forensic-limit.json');
  await writeFile(staged, JSON.stringify(limitedReport));
  await request('metadataReport', { ...scope, staged });
  assert.deepEqual(await request('metadataReport', scope), limitedReport);
  const unsafe = path.join(run, 'forensic-limit-with-finding.json');
  await writeFile(unsafe, JSON.stringify({ ...limitedReport, findings: [{ code: 'test-unbound-finding' }] }));
  await rejected('metadataReport', { ...scope, staged: unsafe }, 'SOURCE_CHANGED');

  const evidence = { outcome: 'PASS', run, executable, coreSha256: sha(await readFile(executable)), prefixBytes,
    samePrefixSha256: sha(oldBytes.subarray(0, prefixBytes)), sourceBytes: oldBytes.length, preservedMtime: true,
    old: { ...select, sha256: sha(oldBytes) }, current: { ...current, sha256: sha(newBytes) },
    oldReportsAndExportsRejected: true, staleReportsCannotReplaceCurrent: true, oldHistoryRetained: true,
    managedBlobChangeRevokesSavedReports: true, managedSourceRecoveredByVerifiedRescan: true,
    limitOnlyForensicReportRemainsAvailable: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
} finally {
  core.close();
}
