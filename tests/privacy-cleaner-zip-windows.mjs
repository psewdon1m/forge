import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';
import { onePagePdf, oneWorksheetXlsx } from './document-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-cleaner-zip-'));
const title = 'Verified ZIP qualification';
const project = path.join(run, title);
const core = new CoreClient(executable);
const sevenZip = process.env.FORGE_TEST_7Z ?? '7z';
const verifyOffice = Boolean(process.env.FORGE_PRIVACY_OFFICE_IMAGE_ID);
const credentialsTool = process.env.FORGE_C2PA_EXECUTABLE;
const credentialsFixtures = process.env.FORGE_C2PA_TEST_FIXTURES;
const canary = 'PRIVATE_ARCHIVE_LABEL_1642';
const oldPolicy = { requireVerification: true, policyId: 'privacy.verified-media.v1',
  policyDigest: 'fe7c009b5cf59fcf24d10f8393f4e770c3b20351f25ed3e468204d471c78025c' };
const zipPolicy = { requireVerification: true, policyId: 'privacy.verified-archives.v1',
  policyDigest: 'a228dd16adbe58bf1a258c0df2f7b2baab485056b0c228fc3277ca0ecde8d8fd' };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const local = (folder, file) => path.join(project, folder, file);
let app;
let revision;

function u32(value, endian) {
  const bytes = Buffer.alloc(4);
  if (endian === 'le') bytes.writeUInt32LE(value);
  else bytes.writeUInt32BE(value);
  return bytes;
}
function pngChunk(type, data) {
  const bytes = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([u32(data.length), bytes, u32(crc32(bytes))]);
}
function png() {
  const ihdr = Buffer.concat([u32(2), u32(1), Buffer.from([8, 2, 0, 0, 0])]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr),
    pngChunk('tEXt', Buffer.from(`Author\0${canary}`)),
    pngChunk('IDAT', deflateSync(Buffer.from([0, 63, 85, 103, 3, 11, 249]))), pngChunk('IEND', Buffer.alloc(0))]);
}
const pcm = Buffer.from([40, 128, 70]);
function wave() {
  return Buffer.concat([Buffer.from('RIFF'), u32(40, 'le'), Buffer.from('WAVEfmt '), u32(16, 'le'),
    Buffer.from([1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x40, 0x1f, 0, 0, 1, 0, 8, 0]),
    Buffer.from('data'), u32(pcm.length, 'le'), pcm, Buffer.from([7])]);
}
function docx() {
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  return zipSync({
    '[Content_Types].xml': Buffer.from(`<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    '_rels/.rels': Buffer.from(`<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/document.xml': Buffer.from(`<w:document xmlns:w="${word}"><w:body><w:p><w:r><w:t>Visible Word document in ZIP</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`),
  });
}
function centralRecords(bytes) {
  let end = bytes.length - 22;
  while (bytes.readUInt32LE(end) !== 0x06054b50 && end > 0) end--;
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  return Array.from({ length: count }, () => {
    assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
    const local = bytes.readUInt32LE(offset + 42);
    const length = bytes.readUInt16LE(offset + 28);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + length);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const record = { local, central: offset, name, start, bytes: bytes.readUInt32LE(offset + 20) };
    offset += 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    return record;
  });
}
function withDataDescriptor(name, payload) {
  const original = Buffer.from(zipSync({ [name]: payload }));
  const [record] = centralRecords(original);
  const descriptor = Buffer.concat([u32(0x08074b50, 'le'), original.subarray(14, 26)]);
  const bytes = Buffer.concat([original.subarray(0, record.central), descriptor, original.subarray(record.central)]);
  const central = record.central + descriptor.length;
  bytes.writeUInt16LE(bytes.readUInt16LE(6) | 8, 6);
  bytes.writeUInt16LE(bytes.readUInt16LE(central + 8) | 8, central + 8);
  bytes.fill(0, 14, 26);
  bytes.writeUInt32LE(central, bytes.length - 6);
  return bytes;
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
  const id = randomUUID();
  await apply({ kind: 'connect', id, source: { nodeId, portId }, target: { nodeId: target, portId: input } });
  return id;
}
const config = (mode, rebuildZipMembers = true) => ({ cleanerOptionsSchemaVersion: 2, mode, rebuildZipMembers });
async function graph(folder, label, settings, policy, row) {
  const input = await portal('directory', `${label} inputs`, -310, row, { folder: [folder] });
  const cleaner = await portal('metadata-cleaner', `${label} Cleaner`, 0, row, { config: settings });
  const saver = await portal('saver', `${label} Saver`, 340, row, { config: { folder: `released-${label}`, ...policy } });
  const dataset = await portal('dataset', `${label} answers`, 680, row);
  await mkdir(path.join(project, `released-${label}`));
  await wire(input, 'files', cleaner, 'files');
  const savedLink = await wire(cleaner, 'files', saver, 'files');
  await wire(cleaner, 'signal', saver, 'trigger');
  await wire(cleaner, 'data', dataset, 'data');
  return { cleaner, saver, savedLink, dataset, label };
}
async function clean(graph) {
  const result = await request({ kind: 'runMetadataCleaner', targetId: graph.cleaner, operationId: randomUUID() });
  const table = (await request({ kind: 'datasetWorkbook', nodeId: graph.dataset })).workbook.sheets.flatMap(sheet => sheet.rows.map(row => row.cells));
  await writeFile(path.join(run, `${graph.label}-report.json`), JSON.stringify({ result, table }, null, 2));
  assert(!JSON.stringify(table).includes(canary));
  return { result, table };
}
function publish(graph, folder = `released-${graph.label}`) {
  return core.request({ kind: 'publishVerifiedExport', targetId: graph.saver, baseRevision: revision,
    operationId: randomUUID(), destination: path.join(project, folder) });
}
function manifest(bytes) {
  return Object.entries(unzipSync(bytes)).map(([name, data]) => ({ format: name.split('.').at(-1), sha256: digest(data),
    ...(name.endsWith('.zip') ? { members: manifest(data) } : {}) }));
}
function verify(bytes, proof) {
  const plan = Buffer.from(JSON.stringify(proof));
  const result = spawnSync(executable, ['--verify-privacy-zip'], { input: Buffer.concat([u32(plan.length), plan, bytes]),
    windowsHide: true, timeout: 15_000 });
  assert.ifError(result.error);
  return result;
}

function credentials(filename, settings) {
  const result = spawnSync(credentialsTool, [filename, '--settings', settings, '--detailed'], {
    encoding: 'utf8', windowsHide: true, timeout: 15_000,
  });
  assert.ifError(result.error);
  return result;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['native', 'mixed', 'encrypted', 'bad', 'documents', 'direct', 'ten-files']) await mkdir(path.join(project, folder));
  const signedPath = credentialsTool && credentialsFixtures ? path.join(credentialsFixtures, 'C.jpg') : null;
  const signed = signedPath ? await readFile(signedPath) : null;
  const pngBytes = png();
  const archive = zipSync({ [`папка-${canary}/`]: new Uint8Array(), [`папка-${canary}/cover.png`]: [pngBytes, { comment: canary }],
    [`${canary}/nested.zip`]: withDataDescriptor(`${canary}.wav`, wave()),
    ...(signed ? { 'signed.jpg': signed } : {}) });
  const commented = Buffer.concat([archive, Buffer.from(canary)]);
  commented.writeUInt16LE(Buffer.byteLength(canary), archive.length - 2);
  await writeFile(local('native', 'pack.zip'), commented);

  const mixed = Buffer.from(zipSync({ 'kept.png': pngBytes, '../escape.png': pngBytes, 'link.png': pngBytes, 'uncovered.bin': Buffer.from(canary) }));
  const symlink = centralRecords(mixed).find(record => record.name === 'link.png');
  mixed[symlink.central + 5] = 3;
  mixed.writeUInt32LE(0xa1ff0000, symlink.central + 38);
  const mixedPath = local('mixed', 'pack.zip');
  await writeFile(mixedPath, mixed);
  const encrypted = `${canary}.opaque`;
  await writeFile(path.join(run, encrypted), Buffer.from('Fixture for an encrypted unknown member'));
  const encryptedOnly = local('encrypted', 'pack.zip');
  await writeFile(encryptedOnly, zipSync({ 'kept.png': pngBytes }));
  for (const filename of [mixedPath, encryptedOnly]) {
    const created = spawnSync(sevenZip, ['a', '-tzip', '-mem=ZipCrypto', '-pqualification-only', filename, encrypted], { cwd: run, windowsHide: true });
    assert.ifError(created.error);
    assert.equal(created.status, 0, `${created.stdout}\n${created.stderr}`);
  }
  const mixedBytes = await readFile(mixedPath);
  const crypto = centralRecords(mixedBytes).find(record => record.name === encrypted);
  assert.equal(mixedBytes.readUInt16LE(crypto.central + 8) & 1, 1);

  const duplicate = Buffer.from(zipSync({ 'one.png': pngBytes, 'two.png': pngBytes }));
  const second = centralRecords(duplicate)[1];
  duplicate.write('one.png', second.local + 30);
  duplicate.write('one.png', second.central + 46);
  await writeFile(local('bad', '01-duplicate.zip'), duplicate);
  const conflicting = Buffer.from(zipSync({ 'name.png': pngBytes }));
  conflicting.write('otherpng', 30);
  await writeFile(local('bad', '02-conflicting.zip'), conflicting);
  await writeFile(local('bad', '03-inflation.zip'), zipSync({ 'sample.txt': Buffer.alloc(5 * 1024 * 1024, 65) }));
  let nested = zipSync({ 'name.png': pngBytes });
  for (let depth = 0; depth < 6; depth++) nested = zipSync({ 'nested.zip': nested });
  await writeFile(local('bad', '04-depth.zip'), nested);

  const docs = Buffer.from(zipSync({ [`${canary}.docx`]: docx(), 'visible.pdf': onePagePdf('Visible PDF in ZIP'),
    'vector.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="red"/></svg>'),
    'nested.zip': zipSync({ 'literal.txt': Buffer.from('A literal note in a nested archive') }),
    ...(verifyOffice && { 'workbook.xlsx': oneWorksheetXlsx('Visible worksheet in ZIP') }) }));
  await writeFile(local('documents', 'pack.zip'), docs);

  const native = await graph('native', 'Native', config('uncompromising'), oldPolicy, 0);
  const safe = await graph('mixed', 'Mixed', config('safe'), zipPolicy, 280);
  const strict = await graph('encrypted', 'Restricted', config('uncompromising'), zipPolicy, 560);
  const bad = await graph('bad', 'Bad', config('uncompromising'), zipPolicy, 840);
  const desktop = await graph('documents', 'Documents', config('uncompromising', false), oldPolicy, 1140);
  const ordinary = await portal('saver', 'Ordinary Saver', 460, 1330, { config: { folder: 'ordinary' } });
  const ordinaryLink = await wire(safe.cleaner, 'files', ordinary, 'files');

  const readyPlan = (await request({ kind: 'metadataCleanerStatus', targetId: native.cleaner })).plan;
  assert.deepEqual([readyPlan.candidates, readyPlan.blocked, readyPlan.knownInputBytes], [1, 0, commented.length]);
  assert.equal(readyPlan.formats[0].output, 'ZIP');
  assert.match(readyPlan.formats[0].warning, /Every member/u);
  const disabledPlan = (await request({ kind: 'metadataCleanerStatus', targetId: desktop.cleaner })).plan;
  assert.deepEqual(disabledPlan.formats[0].reasons, { 'ZIP rebuild is disabled': 1 });
  const complete = await clean(native);
  assert.equal(complete.result.cleaned, 1, `See ${run}`);
  assert.match(JSON.stringify(complete.table), /Complete for the verified ZIP profile/u);
  for (const field of ['Original → Planned output', 'zip → ZIP', 'Output excludes', 'Preserved', 'Not assessed', 'C2PA Content Credentials']) {
    assert(JSON.stringify(complete.table).includes(field), field);
  }
  assert.match((await publish(native, 'direct')).error.message, /allows ZIP/u);
  await apply({ kind: 'editWorkflow', id: native.saver, config: { ...zipPolicy, folder: 'released-Native' } });
  assert.equal((await publish(native, 'direct')).value, 1);
  const direct = await readFile(path.join(project, 'direct', 'publication', 'file-0001.zip'));
  const members = unzipSync(direct);
  assert.deepEqual(Object.keys(members), ['file-0001.png', 'file-0002.zip', ...(signed ? ['file-0003.png'] : [])]);
  const waveOut = unzipSync(members['file-0002.zip'])['file-0001.wav'];
  assert.deepEqual(Buffer.from(waveOut.subarray(44, 47)), pcm);
  assert(!direct.includes(canary) && !Buffer.from(members['file-0001.png']).includes('tEXt'));
  assert.equal(verify(direct, manifest(direct)).status, 0);
  if (signed) {
    const settings = path.join(run, 'credentials-settings.json');
    const output = path.join(run, 'rebuilt.png');
    await writeFile(settings, JSON.stringify({ verify: { verify_trust: true, ocsp_fetch: false, remote_manifest_fetch: false, verify_after_reading: true } }));
    const original = credentials(signedPath, settings);
    assert.equal(original.status, 0, original.stderr);
    const codes = JSON.parse(original.stdout).validation_results.activeManifest.success.map(item => item.code);
    assert(codes.includes('claimSignature.validated') && codes.includes('assertion.dataHash.match'));
    await writeFile(output, members['file-0003.png']);
    const rebuilt = credentials(output, settings);
    assert.match(rebuilt.stdout + rebuilt.stderr, /no claim|no manifest/iu);
    assert.equal(digest(await readFile(signedPath)), digest(signed));
  }
  assert.equal(spawnSync(sevenZip, ['t', path.join(project, 'direct', 'publication', 'file-0001.zip')], { windowsHide: true }).status, 0);

  const altered = Buffer.from(direct);
  const pack = centralRecords(altered).find(record => record.name.endsWith('.zip'));
  const inside = altered.subarray(pack.start, pack.start + pack.bytes);
  const first = centralRecords(inside)[0];
  inside[first.local + 30] = 120;
  inside[first.central + 46] = 120;
  const newChecksum = crc32(inside);
  altered.writeUInt32LE(newChecksum, pack.local + 14);
  altered.writeUInt32LE(newChecksum, pack.central + 16);
  assert.notEqual(verify(altered, manifest(altered)).status, 0);
  assert.notEqual(verify(Buffer.concat([direct, Buffer.from(canary)]), manifest(direct)).status, 0);

  const partial = await clean(safe);
  assert.deepEqual([partial.result.total, partial.result.cleaned, partial.result.failed, partial.result.partial], [1, 0, 1, 1]);
  const report = JSON.stringify(partial.table);
  for (const label of ['Encrypted member', 'Unsafe path, link or attributes', 'Unsupported member format or features', 'Private partial output']) {
    assert(report.includes(label), label);
  }
  assert(!report.includes('escape.png'));
  const linked = await request({ kind: 'linkedAssets', targetId: ordinary, linkId: ordinaryLink, offset: 0, limit: 10 });
  assert.equal(linked.total, 1);
  assert.equal(linked.items[0].name, 'file-0001.zip');
  const leaked = await core.request({ kind: 'exportLinkedWorkflowFile', targetId: ordinary, linkId: ordinaryLink,
    sourceRevision: linked.sourceRevision, versionId: linked.items[0].versionId, destination: path.join(project, 'must-not-release.zip') });
  assert.equal(leaked.error?.code, 'RELEASE_GATE_REJECTED');
  assert.equal((await publish(safe)).error?.code, 'RELEASE_GATE_REJECTED');
  const refused = await clean(strict);
  assert.equal(refused.result.failed, 1);
  assert.match(JSON.stringify(refused.table), /CLEAN_ZIP_ENCRYPTED_MEMBER/u);
  assert.equal((await request({ kind: 'linkedAssets', targetId: strict.saver, linkId: strict.savedLink, offset: 0, limit: 10 })).total, 0);
  assert.equal((await publish(strict)).error?.code, 'RELEASE_GATE_REJECTED');
  assert.equal((await clean(bad)).result.failed, 4);
  const noConsent = await clean(desktop);
  assert.equal(noConsent.result.failed, 1);
  assert.match(JSON.stringify(noConsent.table), /CLEAN_ZIP_CONSENT_REQUIRED/u);
  await apply({ kind: 'editWorkflow', id: native.cleaner, config: config('uncompromising', false) });
  assert.equal((await publish(native)).error?.code, 'RELEASE_GATE_REJECTED');

  const ten = await graph('ten-files', 'Ten inputs', config('safe'), zipPolicy, 1500);
  await Promise.all([
    ...Array.from({ length: 9 }, (_, index) => writeFile(local('ten-files', `original-${index + 1}.png`), members['file-0001.png'])),
    writeFile(local('ten-files', `${canary}.step`), [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('fixture'),'2;1');",
      "FILE_NAME('fixture.step','2026-12-08T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));", 'ENDSEC;', 'DATA;', 'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n')),
  ]);
  const tenPlan = (await request({ kind: 'metadataCleanerStatus', targetId: ten.cleaner })).plan;
  assert.deepEqual([tenPlan.candidates, tenPlan.blocked], [9, 1]);
  assert.deepEqual(tenPlan.formats.find(row => row.input === 'step')?.reasons, { 'No verified output profile': 1 });
  const incomplete = await clean(ten);
  assert.deepEqual([incomplete.result.total, incomplete.result.cleaned, incomplete.result.failed], [10, 9, 1]);
  assert.equal((await request({ kind: 'linkedAssets', targetId: ten.saver, linkId: ten.savedLink, offset: 0, limit: 20 })).total, 9);
  assert.equal((await publish(ten)).error?.code, 'RELEASE_GATE_REJECTED');

  core.close();
  app = await _electron.launch({ executablePath: electron, args: [root], env: { ...process.env,
    FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const cleanerCard = page.locator(`.react-flow__node[data-id="${desktop.cleaner}"]`);
  const forecast = cleanerCard.locator('.cleaner-plan summary');
  await expect(forecast).toContainText('0 eligible for checks · 1 blocked');
  const rebuildZip = cleanerCard.getByRole('checkbox', { name: 'Rebuild ZIP contents' });
  await rebuildZip.click();
  await expect(rebuildZip).toBeChecked();
  await expect(forecast).toContainText('1 eligible for checks · 0 blocked');
  await forecast.click();
  await expect(cleanerCard.getByText(/Rebuilt files lose their original signatures/u)).toBeVisible();
  await forecast.click();
  const saverCard = page.locator(`.react-flow__node[data-id="${desktop.saver}"]`);
  await saverCard.getByLabel('Verified formats').selectOption('archives');
  await expect.poll(() => page.evaluate(async ([cleaner, saver]) => {
    const { space } = (await window.forge.project.view()).value;
    const config = id => JSON.parse(space.nodes.find(node => node.id === id).content.payload).config;
    return [config(cleaner).rebuildZipMembers, config(saver).policyId];
  }, [desktop.cleaner, desktop.saver])).toEqual([true, zipPolicy.policyId]);
  const finished = await page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return api.runWorkflow({ projectId: space.projectId, nodeId });
  }, desktop.cleaner);
  assert.equal(finished.value?.failed, 0, JSON.stringify(finished));
  await expect(cleanerCard.getByText('Last run · 1 completed · 0 blocked · 0 partial')).toBeVisible();
  const release = path.join(project, 'released-Documents', 'publication');
  await expect.poll(() => readdir(release).catch(() => []), { timeout: 45_000 }).toEqual(['file-0001.zip']);
  const rebuilt = await readFile(path.join(release, 'file-0001.zip'));
  const docsOut = unzipSync(rebuilt);
  const expectedNames = ['file-0001.pdf', 'file-0002.pdf', 'file-0003.png', 'file-0004.zip'];
  if (verifyOffice) expectedNames.push('file-0005.pdf');
  assert.deepEqual(Object.keys(docsOut), expectedNames);
  const nestedDocs = unzipSync(docsOut['file-0004.zip']);
  const checkedPdfs = [docsOut['file-0001.pdf'], docsOut['file-0002.pdf'], nestedDocs['file-0001.pdf']];
  if (verifyOffice) checkedPdfs.push(docsOut['file-0005.pdf']);
  for (const output of checkedPdfs) {
    assert.equal((await PDFDocument.load(output)).getPageCount(), 1);
    assert(!Buffer.from(output).includes('/Font'));
  }
  assert.equal(verify(rebuilt, manifest(rebuilt)).status, 0);
  assert.equal(digest(await readFile(local('documents', 'pack.zip'))), digest(docs));
  assert.equal(digest(await readFile(local('mixed', 'pack.zip'))), digest(mixedBytes));
  assert.equal(digest(await readFile(local('native', 'pack.zip'))), digest(commented));
  console.log(JSON.stringify({ outcome: 'PASS', run, twoPublished: true, nestedOfficeTextPdfAndSvg: true, archivedXlsx: verifyOffice, realEncryptedMember: true,
    safePartialPrivateOutput: true, ordinaryAndVerifiedSaverBlocked: true, uncompromisingDenied: true,
    structureLimitAndDepthBlocked: true, utf8PathsAndDataDescriptor: true, explicitOptInAndRevocation: true,
    nestedVerifierMutationsRejected: 2, exactSourceBytes: true, signatureRemoved: Boolean(signed),
    verifiedForecastAndComparison: true, partialTenFilesRetainedPrivately: 9 }));
} finally {
  core.close();
  await app?.close();
}
