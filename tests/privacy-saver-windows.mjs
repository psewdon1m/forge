import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { PDFDocument, PDFName, PDFNumber, PDFRawStream, rgb } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';
import { pdfAuthorRevision } from './document-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-saver-'));
const core = new CoreClient(slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe') :
  process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
const title = 'Verified Export Qualification';
const project = path.join(run, title);
const sources = path.join(project, 'files');
const directory = path.join(project, 'released');
const alternative = path.join(project, 'alternative');
const privateValue = 'PRIVATE_HOST_SOURCE_CANARY';
const policy = {
  requireVerification: true,
  policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6',
};
const saverConfig = { ...policy, folder: 'released' };
const legacy = { mode: 'full' };
const safe = { cleanerOptionsSchemaVersion: 2, mode: 'safe' };
const strict = { ...safe, mode: 'uncompromising' };
let app;
let revision;

function chunk(kind, payload) {
  const contents = Buffer.concat([Buffer.from(kind), payload]);
  const head = Buffer.alloc(4);
  const tail = Buffer.alloc(4);
  head.writeUInt32BE(payload.length);
  tail.writeUInt32BE(crc32(contents));
  return Buffer.concat([head, contents, tail]);
}
function png(value, red) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(16);
  header.writeUInt32BE(16, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc(16 * 49);
  for (let row = 0; row < 16; row++) pixels.fill(Buffer.from([red, 94, 78]), row * 49 + 1, row * 49 + 49);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('tEXt', Buffer.from('Comment\0' + value)), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

async function request(input) {
  const reply = await core.request(input);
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
async function connect(source, output, target, input) {
  const id = randomUUID();
  await apply({ kind: 'connect', id, source: { nodeId: source, portId: output }, target: { nodeId: target, portId: input } });
  return id;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  const folder = await portal('directory', 'Files', -350, 20, { folder: ['files'] });
  const button = await portal('signal-button', 'Signal Button', -350, 245);
  const cleaner = await portal('metadata-cleaner', 'Metadata Cleaner', 20, 20, { config: legacy });
  const reportPayload = { workbook: { title: 'Cleaner report', sheets: [] } };
  const report = await portal('dataset', 'Cleaner report', 20, 275, reportPayload);
  const saver = await portal('saver', 'Saver', 400, 20, { config: saverConfig });
  const ordinary = await portal('saver', 'Ordinary Saver', 400, 340, { config: { folder: 'alternative' } });
  const legacyRelay = await portal('metadata-cleaner', 'Legacy relay', 400, 570, { config: legacy });
  await connect(folder, 'files', cleaner, 'files');
  await connect(button, 'signal', cleaner, 'trigger');
  await connect(cleaner, 'files', saver, 'files');
  const ordinaryLink = await connect(cleaner, 'files', ordinary, 'files');
  await connect(cleaner, 'files', legacyRelay, 'files');
  await connect(cleaner, 'signal', saver, 'trigger');
  const reports = [];
  for (let index = 0; index < 11; index++) {
    const extra = await portal('dataset', 'Parallel report ' + (index + 1), -325 + (index % 4) * 235,
      710 + Math.floor(index / 4) * 180, reportPayload);
    await connect(cleaner, 'data', extra, 'data');
    reports.push(extra);
  }
  await connect(cleaner, 'data', report, 'data');
  reports.push(report);
  await mkdir(sources);
  await mkdir(directory);
  await mkdir(alternative);
  const original = path.join(sources, 'Private user file.png');
  const source = png(privateValue, 8);
  await writeFile(original, source);
  await writeFile(path.join(sources, 'Second private source.png'), png(privateValue, 23));

  const cleanInput = { kind: 'runMetadataCleaner', targetId: cleaner };
  const clean = () => request({ ...cleanInput, operationId: randomUUID() });
  const publish = (to = directory, baseRevision = revision) => core.request({ kind: 'publishVerifiedExport',
    targetId: saver, operationId: randomUUID(), baseRevision, destination: to });
  async function rejected(promise) {
    const reply = await promise;
    assert.equal(reply.ok, false, JSON.stringify(reply));
    assert.equal(reply.error.code, 'RELEASE_GATE_REJECTED', JSON.stringify(reply.error));
    assert(!JSON.stringify(reply).includes(privateValue));
  }
  const configure = (id, config) => apply({ kind: 'editWorkflow', id, config });

  assert.equal((await clean()).mode, 'full');
  await rejected(publish());
  await configure(cleaner, safe);
  const checked = await clean();
  assert.equal(checked.cleaned, 2);
  assert.equal(checked.mode, 'safe');
  const workbook = JSON.stringify(await request({ kind: 'datasetWorkbook', nodeId: report }));
  assert(workbook.includes('Passed') && workbook.includes('Source 1'));
  assert(!workbook.includes(privateValue) && !workbook.includes('Private user file.png'));
  const linked = await request({ kind: 'linkedAssets', targetId: ordinary, linkId: ordinaryLink, offset: 0, limit: 12 });
  await rejected(core.request({ kind: 'exportLinkedWorkflowFile', targetId: ordinary, linkId: ordinaryLink,
    sourceRevision: linked.sourceRevision, versionId: linked.items[0].versionId, destination: path.join(alternative, 'should-not-exist.png') }));
  assert.deepEqual(await readdir(alternative), []);
  const relay = await request({ kind: 'runMetadataCleaner', targetId: legacyRelay, operationId: randomUUID() });
  assert.equal(relay.cleaned, 0);
  assert.equal(relay.failed, 2);

  await rejected(publish(directory, revision - 1));
  await configure(saver, { ...saverConfig, policyDigest: '0'.repeat(64) });
  await rejected(publish());
  await configure(saver, saverConfig);
  await configure(cleaner, strict);
  await rejected(publish());
  await configure(cleaner, safe);
  const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
  try {
    const saved = db.prepare('SELECT policy_digest, receipt FROM privacy_receipts ORDER BY version_id').all();
    assert.equal(saved.length, 2);
    for (const record of saved) assert.equal(JSON.parse(Buffer.from(record.receipt)).verification, 'Passed');
  } finally { db.close(); }

  const pendingRun = clean();
  const canceledRun = randomUUID();
  const canceledPublication = core.request({ kind: 'publishVerifiedExport', targetId: saver, operationId: canceledRun,
    baseRevision: revision, destination: alternative });
  await core.cancelAnalysis(canceledRun);
  await pendingRun;
  const canceled = await canceledPublication;
  assert.equal(canceled.error?.code, 'CANCELLED', JSON.stringify(canceled));
  assert.deepEqual(await readdir(alternative), []);

  const released = await publish();
  assert.equal(released.value, 2, JSON.stringify(released.error));
  assert.equal((await publish()).value, 2);
  const publication = path.join(directory, 'publication');
  assert.deepEqual((await readdir(publication)).sort(), ['file-0001.png', 'file-0002.png']);
  const first = await readFile(path.join(publication, 'file-0001.png'));
  assert(!first.includes(privateValue) && !first.includes('tEXt'));
  assert.deepEqual(await readFile(original), source);
  const alias = path.join(alternative, 'qualification-link.png');
  await link(path.join(publication, 'file-0001.png'), alias);
  await rejected(publish());
  await unlink(alias);
  const wrongBytes = Buffer.from(first);
  wrongBytes[25] ^= 1;
  await writeFile(path.join(publication, 'file-0001.png'), wrongBytes);
  await rejected(publish());
  await writeFile(path.join(publication, 'file-0001.png'), first);
  await writeFile(path.join(publication, 'unexpected.json'), '{}');
  await rejected(publish());

  await writeFile(original, png(privateValue.replace('CANARY', 'MUTATE'), 8));
  await rejected(publish(alternative));
  assert.deepEqual(await readdir(alternative), []);
  await writeFile(path.join(sources, 'invalid-encoding.txt'), Buffer.from([0xff, 0xfe, 0x41]));
  const partial = await clean();
  assert.equal(partial.cleaned, 2);
  assert.equal(partial.failed, 1);
  await rejected(publish(alternative));
  assert.deepEqual(await readdir(alternative), []);

  await configure(cleaner, legacy);
  const desktopBase = path.join(run, 'desktop-release');
  await configure(saver, { folder: desktopBase, prefix: 'standard-', suffix: '-copy' });
  core.close();
  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(win => { win.show(); win.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const cleanerCard = page.getByRole('article', { name: 'Metadata Cleaner', exact: true });
  await expect(cleanerCard.getByText('Legacy settings · Full')).toBeVisible();
  await cleanerCard.getByRole('button', { name: 'Review migration' }).click();
  const migration = page.getByRole('dialog', { name: 'Migrate Metadata Cleaner' });
  await migration.getByLabel('New cleaning profile').selectOption('uncompromising');
  await migration.getByRole('button', { name: 'Apply profile' }).click();
  const mode = cleanerCard.getByLabel('Cleaning mode');
  await expect(mode).toHaveValue('uncompromising');
  await mode.selectOption('safe');
  await expect(mode).toHaveValue('safe');
  await expect(page.getByRole('dialog', { name: 'Change cleaning profile' })).toHaveCount(0);
  await mode.selectOption('uncompromising');
  await expect(mode).toHaveValue('uncompromising');
  await expect(mode).toHaveCSS('border-top-width', '0px');
  for (const name of ['Preserve animation', 'Rebuild ZIP contents']) {
    const option = cleanerCard.getByRole('checkbox', { name });
    await expect(option).toHaveCSS('appearance', 'none');
    await option.click();
    await expect(option).toBeChecked();
    await option.click();
    await expect(option).not.toBeChecked();
  }
  const saverCard = page.locator('.react-flow__node[data-id="' + saver + '"]');
  const verification = saverCard.getByRole('checkbox', { name: 'Verified Export' });
  const prefix = saverCard.getByLabel('Prefix');
  const suffix = saverCard.getByLabel('Suffix');
  await expect(prefix).toBeEnabled();
  await verification.check();
  await expect(verification).toHaveCSS('appearance', 'none');
  await expect(saverCard.getByLabel('Verified formats')).toHaveCSS('border-top-width', '0px');
  await expect(prefix).toBeVisible();
  await expect(prefix).toBeDisabled();
  await expect(prefix).toHaveValue('standard-');
  await expect(suffix).toBeDisabled();
  await expect(suffix).toHaveValue('-copy');
  await verification.uncheck();
  await expect(prefix).toBeEnabled();
  await expect(suffix).toBeEnabled();
  await verification.check();
  await saverCard.getByRole('checkbox', { name: 'Save in subfolder' }).click();
  const subfolder = saverCard.getByLabel('Subfolder', { exact: true });
  await subfolder.fill('final/v2');
  await subfolder.press('Enter');
  await expect.poll(() => page.evaluate(async saver => {
    const view = await window.forge.project.view();
    const node = view.value?.space.nodes.find(node => node.id === saver);
    const config = node && JSON.parse(node.content.payload).config;
    return config?.requireVerification === true && config.useSubfolder === true && config.subfolder === 'final/v2';
  }, saver)).toBe(true);
  await page.getByRole('article', { name: 'Signal Button', exact: true }).getByRole('button', { name: 'Send signal' }).click();
  await expect(cleanerCard.getByRole('alert')).toContainText('2 of 3 files cleaned', { timeout: 45_000 });
  const desktopOutput = path.join(desktopBase, 'final', 'v2', 'publication');
  await assert.rejects(readdir(desktopOutput), { code: 'ENOENT' });

  // A second Directory contains just the approved inputs. The same graph
  // now runs through Cleaner and the actual Saver signal path.
  const approved = path.join(project, 'approved');
  await mkdir(approved);
  await writeFile(path.join(approved, 'One.png'), source);
  await writeFile(path.join(approved, 'Two.png'), png(privateValue, 12));
  const document = await PDFDocument.create({ updateMetadata: false });
  document.setAuthor(privateValue);
  await document.attach(Buffer.from(privateValue), 'unpublished.txt');
  document.addJavaScript('PRIVATE_SCRIPT_NAME', '/* PRIVATE_SCRIPT_COMMENT */');
  for (const [width, height] of [[88, 52], [64, 84]]) {
    const sheet = document.addPage([width, height]);
    sheet.drawRectangle({ x: 5, y: 5, width: 20, height: 25, color: rgb(0.2, 0.4, 0.6) });
  }
  const field = document.getForm().createTextField('PRIVATE_FIELD_NAME');
  field.addToPage(document.getPage(0), { x: 38, y: 14, width: 42, height: 18, backgroundColor: rgb(0.9, 0.1, 0.8) });
  field.setText('OK');
  const inputPdf = pdfAuthorRevision(Buffer.from(await document.save({ useObjectStreams: false })), 'PRIVATE_CURRENT_AUTHOR');
  for (const marker of ['/AcroForm', '/JavaScript', '/EmbeddedFiles', '/Prev']) assert(inputPdf.includes(marker), marker);
  const approvedPdf = path.join(approved, 'Paper.pdf');
  await writeFile(approvedPdf, inputPdf);
  const changed = await page.evaluate(async folder => {
    const api = window.forge.project;
    const { value: view } = await api.view();
    return api.apply({ projectId: view.space.projectId, baseRevision: view.revision,
      operationId: window.crypto.randomUUID(), change: { kind: 'setDirectoryFolder', id: folder, folder: ['approved'] } });
  }, folder);
  assert(changed.ok, JSON.stringify(changed.error));
  await expect(cleanerCard.getByText('3 files', { exact: true })).toBeVisible();
  await page.getByRole('article', { name: 'Signal Button', exact: true }).getByRole('button', { name: 'Send signal' }).click();
  await expect(saverCard.locator('[data-state="done"]')).toBeVisible({ timeout: 45_000 });
  const allReports = await page.evaluate(async ids => {
    const api = window.forge.project;
    const { value: { space } } = await api.view();
    return Promise.all(ids.map(nodeId => api.datasetWorkbook({ projectId: space.projectId, nodeId })));
  }, reports);
  for (const reply of allReports) {
    assert(reply.ok, JSON.stringify(reply.error));
    const sheet = reply.value.workbook.sheets.find(item => item.name === 'Sanitization results');
    assert(sheet?.rows.some(row => row.cells[2] === 'Mode' && row.cells[3] === 'Uncompromising'));
    assert(sheet?.rows.some(row => row.cells[2] === 'Independent verification' && row.cells[3] === 'Passed'));
  }
  for (const reportId of reports) {
    await expect(page.locator(`.react-flow__node[data-id="${reportId}"] [data-preview-sheet="Sanitization results"]`))
      .toBeVisible({ timeout: 15_000 });
  }
  const publishedNames = await readdir(desktopOutput);
  assert.equal(publishedNames.length, 3);
  assert.equal(publishedNames.filter(name => /^file-000\d\.png$/u.test(name)).length, 2);
  const publishedPdf = publishedNames.find(name => /^file-000\d\.pdf$/u.test(name));
  assert(publishedPdf);
  const outputPdf = await readFile(path.join(desktopOutput, publishedPdf));
  for (const marker of [privateValue, 'PRIVATE_', 'unpublished.txt', '/AcroForm', '/JavaScript', '/EmbeddedFiles', '/Prev', '/Annots', '/Font', '/Info']) {
    assert(!outputPdf.includes(marker), marker);
  }
  const rebuilt = await PDFDocument.load(outputPdf, { updateMetadata: false });
  assert.deepEqual(rebuilt.getPages().map(sheet => sheet.getSize()), [{ width: 88, height: 52 }, { width: 64, height: 84 }]);
  assert.equal(rebuilt.getAuthor(), undefined);
  assert.equal(rebuilt.catalog.has(PDFName.of('Names')), false);
  const images = rebuilt.context.enumerateIndirectObjects().map(([, object]) => object)
    .filter(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
  assert.equal(images.length, 2);
  const painted = images[0];
  const width = painted.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber();
  const height = painted.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber();
  const x = Math.floor(width * 70 / 88), y = Math.floor(height * 26 / 52);
  const pixelOffset = (y * width + x) * 3;
  const [red, green, blue] = inflateSync(painted.getContents()).subarray(pixelOffset, pixelOffset + 3);
  assert(red > 215 && green < 60 && blue > 170, 'The form background must survive as visible pixels');
  assert.deepEqual(await readFile(approvedPdf), inputPdf);
  await writeFile(path.join(run, 'observed.json'), JSON.stringify({ verifiedFiles: 3, verifiedPdfPages: 2, currentGraph: true, partialSignalBlocked: true,
    staleSourceBlocked: true, wrongPolicyBlocked: true, ordinarySaverBlocked: true, sidecarCollisionBlocked: true,
    changedBytesBlocked: true, queuedCancellationBlocked: true, legacyDowngradeBlocked: true, linkedFileBlocked: true,
    migrationExplicit: true, pdfFormAppearancePreserved: true, pdfActionsAttachmentsAndHistoryExcluded: true,
    desktopPublication: desktopOutput }, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(slot), verifiedFiles: 3, verifiedPdfPages: 2,
    explicitMigration: true, workflowSignal: true, pdfFormAppearancePreserved: true, pdfActionsAttachmentsAndHistoryExcluded: true,
    parallelDatasetPreviews: reports.length }));
} finally {
  core.close();
  if (app) await app.close();
}
