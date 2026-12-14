import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const inputFormat = process.argv.includes('--csv') || process.env.FORGE_TEST_CLEANER_CSV ? 'csv' : 'pdf';
const run = await mkdtemp(path.join(qualification, 'privacy-cleaner-large-' + inputFormat + '-'));
const title = 'Large ' + inputFormat.toUpperCase() + ' Qualification';
const project = path.join(run, title);
const sourceFile = path.join(project, 'input', 'source.' + inputFormat);
const externalSource = inputFormat === 'csv' ? process.env.FORGE_TEST_CLEANER_CSV : process.env.FORGE_TEST_CLEANER_PDF;
const expectedPages = inputFormat === 'csv' ? Number(process.env.FORGE_TEST_CLEANER_CSV_PAGES ?? 22) : 38;
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
const canary = 'PRIVATE_LARGE_PDF_AUTHOR';
const modes = ['safe', 'uncompromising'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let app;
let revision;

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}

async function change(change) {
  revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
}

async function portal(kind, label, x, y, payload = {}) {
  const id = randomUUID();
  await change({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}

const connect = (source, output, target, input) => change({ kind: 'connect', id: randomUUID(),
  source: { nodeId: source, portId: output }, target: { nodeId: target, portId: input } });

async function fixture() {
  if (inputFormat === 'csv') {
    const records = Array.from({ length: 1055 }, (_, index) =>
      `${index + 1},"Row ${index + 1}, including a quoted comma",T001,A10,20,2,yes`);
    return Buffer.from('\ufeffid,name,ref,category,price,quantity,active\r\n' + records.join('\r\n') + '\r\n');
  }
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setAuthor(canary);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= 38; number++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Source page ${number}`, { x: 30, y: 800, size: 16, font });
  }
  return pdf.save();
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  const input = await portal('directory', 'Source file', 0, 0, { folder: ['input'] });
  await mkdir(path.dirname(sourceFile));
  const originalBytes = externalSource ? await readFile(externalSource) : await fixture();
  const original = inputFormat === 'pdf' ? await PDFDocument.load(originalBytes, { updateMetadata: false }) : undefined;
  if (original) assert.equal(original.getPageCount(), expectedPages);
  assert(Number.isSafeInteger(expectedPages) && expectedPages > 0);
  await writeFile(sourceFile, originalBytes);
  const trigger = await portal('signal-button', 'Run both cleanings', 0, 260);
  for (const [index, mode] of modes.entries()) {
    const cleaner = await portal('metadata-cleaner', mode, 280, index * 340, { config: {
      cleanerOptionsSchemaVersion: 2, mode,
    } });
    const saver = await portal('saver', 'Publish ' + mode, 570, index * 340, { config: {
      folder: mode, requireVerification: true, policyId: 'privacy.strict-raster.v1',
      policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6',
    } });
    await mkdir(path.join(project, mode));
    await connect(input, 'files', cleaner, 'files');
    await connect(trigger, 'signal', cleaner, 'trigger');
    await connect(cleaner, 'files', saver, 'files');
    await connect(cleaner, 'signal', saver, 'trigger');
  }
  core.close();

  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(win => { win.show(); win.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const started = Date.now();
  const execute = () => page.evaluate(async nodeId => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return api.runWorkflow({ projectId: space.projectId, nodeId });
  }, trigger);
  let workflow = await execute();
  for (let attempt = 0; workflow.error?.code === 'PROJECT_BUSY' && attempt < 20; attempt++) {
    await delay(100);
    workflow = await execute();
  }
  assert(workflow.ok, JSON.stringify(workflow.error));
  assert.deepEqual([workflow.value.success, workflow.value.failed], [4, 0]);
  await expect.poll(async () => (await page.evaluate(() => window.forge.project.logsPage({
    before: null, query: 'component:Metadata',
  }))).value?.rows.filter(row => row.summary.startsWith('Run Metadata Cleaner'))
    .map(row => row.summary).sort()).toEqual(['Run Metadata Cleaner · Safe', 'Run Metadata Cleaner · Uncompromising']);
  const results = {};
  for (const mode of modes) {
    const publication = path.join(project, mode, 'publication');
    assert.deepEqual(await readdir(publication), ['file-0001.pdf'], 'Verified publication in ' + mode);
    const bytes = await readFile(path.join(publication, 'file-0001.pdf'));
    for (const marker of [canary, '/Info', '/Metadata', '/EmbeddedFiles', '/Font']) assert(!bytes.includes(marker), marker);
    assert(bytes.includes('/FlateDecode'));
    const output = await PDFDocument.load(bytes, { updateMetadata: false });
    assert.equal(output.getPageCount(), expectedPages);
    if (original) assert.deepEqual(output.getPages().map(p => p.getSize()), original.getPages().map(p => {
      const { width, height } = p.getSize();
      return { width: Math.round(width * 1000) / 1000, height: Math.round(height * 1000) / 1000 };
    }));
    assert.equal(output.getAuthor(), undefined);
    assert.equal(output.catalog.has(PDFName.of('Names')), false);
    const images = output.context.enumerateIndirectObjects().map(([, object]) => object)
      .filter(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
    assert.equal(images.length, expectedPages);
    const uncompressedBytes = images.reduce((sum, image) => sum +
      3 * image.dict.lookup(PDFName.of('Width')).asNumber() * image.dict.lookup(PDFName.of('Height')).asNumber(), 0);
    assert(uncompressedBytes > 128 * 1024 * 1024, 'The uncompressed pages must exceed the original 128 MiB limit');
    results[mode] = { pages: output.getPageCount(), bytes: bytes.length, uncompressedBytes };
  }
  const db = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'), { readOnly: true });
  try {
    const receipts = db.prepare('SELECT receipt FROM privacy_receipts').all().map(row => JSON.parse(Buffer.from(row.receipt)));
    assert.equal(receipts.length, 2);
    for (const receipt of receipts) assert.equal(receipt.verification, 'Passed');
  } finally { db.close(); }
  assert.equal(hash(await readFile(sourceFile)), hash(originalBytes));
  const observed = { pages: expectedPages, inputFormat, inputBytes: originalBytes.byteLength, externalSource: Boolean(externalSource),
    results, independentVerification: 'Passed in both modes',
    elapsedMs: Date.now() - started };
  await writeFile(path.join(run, 'observed.json'), JSON.stringify(observed, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, ...observed }));
} finally {
  core.close();
  await app?.close();
  if (externalSource) {
    await unlink(sourceFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
    for (const mode of modes) {
      await unlink(path.join(project, mode, 'publication', 'file-0001.pdf'))
        .catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
}
