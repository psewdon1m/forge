import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources/bin/forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
const ffmpeg = slot ? path.join(slot, 'resources/bin/metadata-tools/ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
assert(executable && ffmpeg, 'Use the exact Core and pinned FFmpeg');
const parent = path.join(root, '.local/qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'metadata-linkability-'));
const title = 'Metadata source links';
const project = path.join(run, title);
const exportPath = path.join(run, 'summary.json');
const staged = path.join(run, 'forensic.json');
const sha = data => createHash('sha256').update(data).digest('hex');
const join = (...parts) => Buffer.concat(parts.map(item => Buffer.from(item)));
const u16 = value => { const bytes = Buffer.alloc(2); bytes.writeUInt16LE(value); return bytes; };
const u32 = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
const be = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes; };
const jpg = (size, color) => execFileSync(nativeToolPath(ffmpeg), ['-v', 'error', '-nostdin', '-f', 'lavfi',
  '-i', `color=c=${color}:s=${size}`, '-frames:v', '1', '-threads', '1', '-pix_fmt', 'yuvj444p', '-f', 'mjpeg', 'pipe:1'],
{ timeout: 20_000, windowsHide: true });
const primary = jpg('64x48', '0xa25012');
const thumbnail = jpg('32x24', '0x3d64f5');
const otherThumbnail = jpg('32x24', '0x3dbbf5');
const exif = image => {
  const tags = [[0x0103, 3, 6], [0x0201, 4, 56], [0x0202, 4, image.length]];
  return join('II', u16(42), u32(8), u16(0), u32(14), u16(tags.length), ...tags.map(([tag, type, value]) =>
    join(u16(tag), u16(type), u32(1), u32(value))), u32(0), image);
};
const segment = data => { const length = Buffer.alloc(2); length.writeUInt16BE(data.length + 2); return join([0xff, 0xe1], length, data); };
const jpeg = (preview, xml) => join(primary.subarray(0, 2), segment(join('Exif\0\0', exif(preview))),
  segment(join('http://ns.adobe.com/xap/1.0/\0', xml)), primary.subarray(2));
const chunk = (kind, bytes = Buffer.alloc(0)) => join(be(bytes.length), kind, bytes, be(crc32(join(kind, bytes))));
const header = chunk('IHDR', join(be(64), be(48), [8, 2, 0, 0, 0]));
const row = join([0], Buffer.alloc(64 * 3, Buffer.from([28, 71, 173])));
const pixels = chunk('IDAT', deflateSync(join(...Array(48).fill(row))));
const png = (preview, xml, color = false) => join(Buffer.from('89504e470d0a1a0a', 'hex'), header,
  ...(color ? [chunk('cICP', [1, 13, 0, 1])] : []), ...(preview ? [chunk('eXIf', exif(preview))] : []),
  ...(xml ? [chunk('zTXt', join('XML:com.adobe.xmp\0', [0], deflateSync(xml)))] : []), pixels, chunk('IEND'));

let requests = 0;
const privateServer = createServer((_request, response) => { requests++; response.end('synthetic'); });
await new Promise(resolve => privateServer.listen(0, '127.0.0.1', resolve));
const identifier = 'http://127.0.0.1:' + privateServer.address().port + '/PRIVATE_XMP_REFERENCE';
const documentId = 'xmp.did:PRIVATE_SOURCE_DOCUMENT';
const xmp = (attrs, children = '') => '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" ' +
  'xmlns:m="http://ns.adobe.com/xap/1.0/mm/" xmlns:d="http://purl.org/dc/elements/1.1/" xmlns:fake="urn:wrong">' +
  '<rdf:Description ' + attrs + '>' + children + '</rdf:Description></rdf:RDF>';
const selectedName = '01-shared.jpg';
const peerName = '02-shared.png';
const first = jpeg(thumbnail, xmp(`m:DocumentID="${documentId}" d:identifier="${identifier}"`));
const fixtures = {
  [selectedName]: first,
  [peerName]: png(thumbnail, xmp('', `<m:OriginalDocumentID>${documentId}</m:OriginalDocumentID>` +
    `<d:identifier rdf:resource="${identifier}"/>`), true),
  '03-identifier-only.jpg': jpeg(otherThumbnail, xmp(`m:DocumentID="${documentId}"`)),
  '04-full-copy.jpg': first,
  '05-foreign-namespace.jpg': jpeg(otherThumbnail, xmp(`fake:DocumentID="${documentId}"`)),
  '06-ambiguous.png': png(null, xmp(`m:DocumentID="${documentId}"`, '<m:DocumentID>xmp.did:DIFFERENT_DOCUMENT</m:DocumentID>')),
  '07-no-linkable-fields.png': png(null, null),
};

process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'disabled-exiftool.exe');
let core = new CoreClient(executable), app;
const rpc = (kind, args = {}) => core.request({ kind, ...args });
const request = async (kind, args = {}) => {
  const result = await rpc(kind, args);
  assert(result.ok, JSON.stringify(result.error));
  return result.value;
};
try {
  await request('createIn', { parent: run, title });
  const view = await request('view');
  const projectId = view.space.projectId;
  let revision = view.revision;
  const apply = async change => {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  };
  const node = async (kind, x, payload = {}) => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, plainId: randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload),
    } } });
    return id;
  };
  const connect = (source, src, target, dst) => apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: source, portId: src }, target: { nodeId: target, portId: dst } });
  const directory = await node('directory', 0, { folder: ['sources'] });
  const targetId = await node('metadata', 310);
  const dataset = await node('dataset', 620);
  const gallery = await node('gallery', 930, { items: [] });
  const managedTarget = await node('metadata', 1240);
  const managedData = await node('dataset', 1550);
  await connect(directory, 'files', targetId, 'files');
  await connect(targetId, 'metadata', dataset, 'data');
  await connect(gallery, 'images', managedTarget, 'files');
  await connect(managedTarget, 'metadata', managedData, 'data');
  const folder = path.join(project, 'sources');
  await mkdir(folder);
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(folder, name), bytes)));
  const importedFolder = path.join(run, 'managed inputs');
  await mkdir(importedFolder);
  const managedBytes = name => join(fixtures[name], 'Distinct managed fixture');
  await Promise.all([selectedName, peerName].map(name => writeFile(path.join(importedFolder, name), managedBytes(name))));
  const galleryImport = await request('importAssets', { galleryId: gallery, request: { baseRevision: revision, operationId: randomUUID(),
    position: { x: 0, y: 0 }, paths: [selectedName, peerName].map(name => path.join(importedFolder, name)) } });
  assert.equal(galleryImport.items.filter(item => item.asset).length, 2);
  revision = (await request('view')).revision;
  const scan = async id => {
    const { id: resultId } = await request('runMetadata', { request: { targetId: id, baseRevision: revision, operationId: randomUUID() } });
    const { files } = await request('metadataFiles', { targetId: id, resultId, offset: 0, limit: 40 });
    return { resultId, files, targetId: id };
  };
  const file = (scan, name) => {
    const row = scan.files.find(item => path.basename(item.asset.name) === name);
    assert(row, JSON.stringify({ name, available: scan.files.map(item => item.asset.name) }));
    return row.asset;
  };
  const select = (scan, name) => ({ targetId: scan.targetId, resultId: scan.resultId, versionId: file(scan, name).versionId });
  const sourceScan = await scan(targetId);
  const selected = select(sourceScan, selectedName);
  const raw = await request('metadataForensic', selected);
  assert.equal(raw.algorithm, 'forge.metadata.forensic.v6');
  assert.equal(raw.fileSha256, sha(first));
  const thumbnailMatches = raw.findings.filter(row => row.code === 'sharedEmbeddedThumbnail');
  const xmpMatches = raw.findings.filter(row => row.code === 'sharedXmpIdentifier');
  assert.deepEqual(thumbnailMatches.map(row => [path.basename(row.evidence.peerName), row.evidence.thumbnailSha256]), [[peerName, sha(thumbnail)]]);
  assert.deepEqual(xmpMatches.map(row => path.basename(row.evidence.peerName)).sort(), [peerName, '03-identifier-only.jpg']);
  assert.deepEqual(xmpMatches.find(row => path.basename(row.evidence.peerName) === peerName).evidence.matchingFields, [
    { selectedField: 'xmpMM:DocumentID', peerField: 'xmpMM:OriginalDocumentID' },
    { selectedField: 'dc:identifier', peerField: 'dc:identifier' },
  ]);
  assert(raw.findings.some(row => row.code === 'exactDuplicate' && path.basename(row.evidence.name) === '04-full-copy.jpg'));
  assert.equal(raw.checks.find(row => row.name === 'Shared XMP identifiers').status, 'partial');
  const noFields = await request('metadataForensic', select(sourceScan, '07-no-linkable-fields.png'));
  assert(!noFields.findings.some(item => /sharedEmbeddedThumbnail|sharedXmpIdentifier/u.test(item.code)));
  assert(!JSON.stringify(raw).includes(identifier));
  assert(!JSON.stringify(raw).includes(documentId));

  const managedScan = await scan(managedTarget);
  const managed = select(managedScan, selectedName);
  const managedReport = await request('metadataForensic', managed);
  assert(managedReport.findings.some(item => item.code === 'sharedEmbeddedThumbnail'));
  await writeFile(staged, JSON.stringify(managedReport));
  const saved = { ...managed, reportKind: 'forensic' };
  await request('metadataReport', { ...saved, staged });
  assert((await request('metadataReport', saved)).findings.some(item => item.code === 'sharedXmpIdentifier'));
  const peerId = select(managedScan, peerName).versionId;
  const blob = path.join(project, 'assets', 'asset-' + peerId + '.png');
  const before = await stat(blob);
  const damaged = Buffer.from(await readFile(blob));
  assert.deepEqual(damaged, managedBytes(peerName));
  damaged[damaged.length - 1] ^= 1;
  try {
    await writeFile(blob, damaged);
    await utimes(blob, before.atime, before.mtime);
    assert.equal(await request('metadataReport', saved), null);
    assert.equal((await rpc('metadataPublicReport', saved)).error?.code, 'METADATA_REPORT_REQUIRED');
    assert.equal((await rpc('metadataReport', { ...saved, staged })).error?.code, 'SOURCE_CHANGED');
    const work = await request('datasetWorkbook', { nodeId: managedData });
    assert(!JSON.stringify(work).includes('Forensic'));
  } finally {
    await writeFile(blob, managedBytes(peerName));
    await utimes(blob, before.atime, before.mtime);
  }
  assert.equal(await request('metadataReport', saved), null);
  const fresh = await request('metadataForensic', managed);
  assert(fresh.findings.some(item => item.code === 'sharedEmbeddedThumbnail'));
  assert.equal(fresh.fileSha256, managedReport.fileSha256);
  await core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const native = await app.browserWindow(page);
  await native.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await native.dispose();
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.project] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: files.exportPath });
  }, { project, exportPath });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  const value = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  await expect.poll(async () => (await value('metadataStatus', { projectId, targetId })).state, { timeout: 45_000 }).toBe('current');
  const current = await value('metadataStatus', { projectId, targetId });
  const selection = { ...selected, projectId, resultId: current.latest.id };
  await expect.poll(async () => !!(await value('metadataAutoStatus', selection))?.risks.some(row => row.kind === 'sharedEmbeddedThumbnail'),
    { timeout: 100_000 }).toBe(true);
  await openSpaceNode(page, page.locator(`.react-flow__node[data-id="${targetId}"]`));
  await page.getByRole('button', { name: file(sourceScan, selectedName).name, exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Selected file fields' });
  await inspector.getByRole('button', { name: 'Privacy Risks', exact: true }).click();
  const shared = inspector.getByRole('listitem').filter({ hasText: 'The same embedded EXIF thumbnail appears in another file' });
  await expect(shared).toContainText('Computed');
  await expect(inspector.getByRole('listitem').filter({ hasText: 'Another file records the same XMP identifier' })).toContainText('Recorded assertion');
  await shared.getByRole('button', { name: 'Review Forensic evidence' }).click();
  const forensic = inspector.getByRole('region', { name: 'Forensic analysis' });
  await expect(forensic.locator('summary').filter({ hasText: 'Byte-identical EXIF thumbnail in another file' })).toBeVisible();
  await forensic.getByRole('button', { name: 'Export evidence summary' }).click();
  await expect(forensic.getByRole('status')).toHaveText('Evidence summary exported.');
  const publicJson = await readFile(exportPath, 'utf8');
  const data = JSON.stringify(await value('datasetWorkbook', { projectId, nodeId: dataset }));
  for (const product of [publicJson, data]) {
    for (const secret of [identifier, documentId, sha(thumbnail), peerName, 'matchingFields', 'linkabilitySources']) {
      assert(!product.includes(secret), secret);
    }
  }
  for (const [name, bytes] of Object.entries(fixtures)) assert.deepEqual(await readFile(path.join(folder, name)), bytes);
  assert.equal(requests, 0);

  await app.close();
  app = undefined;
  core = new CoreClient(executable);
  const budgetTitle = 'Linkability peer budget';
  const budgetFolder = path.join(run, budgetTitle);
  await request('createIn', { parent: run, title: budgetTitle });
  const names = Array.from({ length: 27 }, (_, index) => String(index).padStart(2, '0') + '.png');
  await Promise.all(names.map(name => writeFile(path.join(budgetFolder, name), join(png(thumbnail, null), name))));
  revision = (await request('view')).revision;
  const budgetDirectory = await node('directory', 0), budgetTarget = await node('metadata', 310);
  await connect(budgetDirectory, 'files', budgetTarget, 'files');
  const budget = await request('metadataForensic', select(await scan(budgetTarget), names[0]));
  assert.equal(budget.linkabilitySources.length, 24);
  assert.equal(budget.findings.filter(row => row.code === 'sharedEmbeddedThumbnail').length, 24);
  assert.equal(budget.checks.find(row => row.name === 'Shared EXIF thumbnails').status, 'limit');
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({ findings: [...thumbnailMatches, ...xmpMatches],
    sourceProvenance: raw.linkabilitySources, publicJson: JSON.parse(publicJson), loopbackRequests: requests,
    peerBudget: { sourceFiles: names.length, checked: budget.linkabilitySources.length, coverage: 'limit' } }, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(slot), files: Object.keys(fixtures).length,
    matches: thumbnailMatches.length + xmpMatches.length, peerChangedWithRestoredMtimeInvalidated: true,
    rawIdentifiersAndPeerNamesExcludedFromPublic: true, noUrlRequests: true, boundedPeerRead: true, sourcePreserved: true }));
} finally {
  await core.close();
  await app?.close();
  await new Promise(resolve => privateServer.close(resolve));
}
