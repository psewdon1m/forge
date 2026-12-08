import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { zipSync } from 'fflate';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact Windows candidate or dev Core');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'inspector-structure-budget-'));
const title = 'Inspector structure budget';
const project = path.join(run, title);
process.env.FORGE_METADATA_EXIFTOOL = path.join(run, 'not-installed.exe');
const core = new CoreClient(executable);
let app;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const MiB = 1024 * 1024;

function tiff({ cycle = false } = {}) {
  // Classic little-endian TIFF with one IFD entry and its next-IFD pointer.
  const bytes = Buffer.from('49492a0008000000010000010400010000002000000000000000', 'hex');
  if (cycle) {
    bytes.writeUInt32LE(8, bytes.length - 4);
    return bytes;
  }
  return bytes.subarray(0, bytes.length - 2);
}

const zip = entries => Buffer.from(zipSync(entries, { level: 6 }));
const safeText = Buffer.from('The following ordinary metadata is still available.');
const archive = zip({ 'fixture-oversized.txt': Buffer.alloc(4 * MiB + 1, 65), 'regular.txt': safeText });
const collection = zip({ 'first.txt': Buffer.alloc(4 * MiB - 128, 66), 'second.txt': Buffer.alloc(4 * MiB - 128, 67),
  'third.txt': Buffer.alloc(4 * MiB - 128, 68), 'remaining-budget.txt': Buffer.alloc(512, 69), 'regular.txt': safeText });
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (let index = 1; index <= 140; index++) {
  const page = pdf.addPage([260, 180]);
  page.drawText('Ordinary fixture page ' + index, { x: 18, y: 120, size: 12, font });
}
await pdf.attach(Buffer.alloc(2 * MiB + 1, 70), 'fixture-attachment.txt', { mimeType: 'text/plain' });
await pdf.attach(safeText, 'regular.txt', { mimeType: 'text/plain' });
const complexPdf = Buffer.from(await pdf.save({ useObjectStreams: false }));
const healthy = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
const fixtures = {
  '01-archive.zip': archive, '02-archive-total.zip': collection, '03-ifd-truncated.tif': tiff(),
  '04-ifd-cycle.tif': tiff({ cycle: true }), '05-complex.pdf': complexPdf,
  '06-unreadable.pdf': Buffer.from('%PDF-1.7\nIncomplete source document\n'), '07-healthy.png': healthy,
};

async function request(kind, options = {}) {
  const reply = await core.request({ kind, ...options });
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}

const resource = (report, name) => report.structure.artifacts.find(item => item.name === name);
const diagnostic = (report, analyzer) => report.structure.diagnostics.find(item => item.analyzer === analyzer);
const findReasons = (report, analyzer) => report.structure.diagnostics.filter(item => item.analyzer === analyzer).map(item => item.reason);

try {
  await request('createIn', { parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  const initial = await request('view');
  const projectId = initial.space.projectId;
  let revision = initial.revision;
  async function apply(change) {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  }
  async function portal(kind, x) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  }
  const directory = await portal('directory', 0), targetId = await portal('metadata', 320);
  const dataset = await portal('dataset', 620);
  const wire = (nodeId, portId, targetId, input) =>
    apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: targetId, portId: input } });
  await wire(directory, 'files', targetId, 'files');
  await wire(targetId, 'metadata', dataset, 'data');
  const result = await request('runMetadata', { request: { targetId, baseRevision: revision, operationId: randomUUID() } });
  const { files } = await request('metadataFiles', { targetId, resultId: result.id, offset: 0, limit: 20 });
  assert.equal(files.length, Object.keys(fixtures).length);
  function selection(name, resultId = result.id) {
    const file = files.find(item => item.asset.name === name);
    assert(file, name);
    return { targetId, resultId, versionId: file.asset.versionId };
  }
  const reports = {};
  const pid = core.pid;
  for (const [name, fixture] of Object.entries(fixtures)) {
    reports[name] = await request('metadataDeep', selection(name));
    assert.equal(reports[name].fileSha256, sha(fixture));
    assert.equal(core.pid, pid);
  }
  assert.equal(resource(reports['01-archive.zip'], 'fixture-oversized.txt')?.reason, 'member_byte_limit');
  assert.equal(resource(reports['01-archive.zip'], 'fixture-oversized.txt')?.sha256, null);
  assert.equal(resource(reports['01-archive.zip'], 'regular.txt')?.sha256, sha(safeText));
  assert.equal(resource(reports['02-archive-total.zip'], 'remaining-budget.txt')?.reason, 'total_expanded_byte_limit');
  assert.equal(resource(reports['02-archive-total.zip'], 'regular.txt')?.sha256, sha(safeText));
  assert.equal(diagnostic(reports['03-ifd-truncated.tif'], 'TIFF directories')?.reason, 'tiff_ifd_table_truncated');
  assert.equal(diagnostic(reports['04-ifd-cycle.tif'], 'TIFF directories')?.reason, 'tiff_ifd_cycle');

  const structure = reports['05-complex.pdf'];
  for (const reason of ['pdf_object_index_limit', 'pdf_page_index_limit', 'pdf_attachment_byte_limit']) {
    assert(findReasons(structure, 'PDF structure').includes(reason), reason);
  }
  assert.equal(resource(structure, 'fixture-attachment.txt')?.reason, 'pdf_attachment_byte_limit');
  assert.equal(resource(structure, 'fixture-attachment.txt')?.sha256, null);
  assert.equal(resource(structure, 'regular.txt')?.sha256, sha(safeText));
  assert.equal(structure.structure.observations.find(item => item.property === 'Pages inspected')?.value.length, 32);
  assert.equal(structure.structure.observations.find(item => item.property === 'Object index')?.value.length, 256);
  assert.equal(diagnostic(reports['06-unreadable.pdf'], 'PDF structure')?.reason, 'pdf_parse_failed');
  assert(reports['07-healthy.png'].structure.coverage.some(row => row.analyzer === 'PNG chunks' && row.status === 'complete'));
  const denied = path.join(run, 'blocked.txt');
  assert.equal((await core.request({ kind: 'metadataExportArtifact', ...selection('01-archive.zip'),
    artifactId: resource(reports['01-archive.zip'], 'fixture-oversized.txt').id, destination: denied })).ok, false);
  await assert.rejects(readFile(denied), { code: 'ENOENT' });
  for (const [name, bytes] of Object.entries(fixtures)) {
    assert.deepEqual(await readFile(path.join(project, name)), bytes, name);
  }
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron,
    args: slot ? [] : [root], env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const browser = await app.browserWindow(page);
  await browser.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await browser.dispose();
  const summaryPath = path.join(run, 'public-summary.json');
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.project] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.summaryPath });
  }, { project, summaryPath });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  const value = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  };
  let current;
  await expect.poll(async () => {
    const status = await value('metadataStatus', { projectId, targetId });
    current = status.state === 'current' ? status.latest : undefined;
    return current?.itemCount;
  }, { timeout: 45_000 }).toBe(files.length);
  const zipSelection = { projectId, ...selection('01-archive.zip', current.id) };
  await expect.poll(async () => !!(await value('metadataReport', { ...zipSelection, reportKind: 'deep' })),
    { timeout: 90_000 }).toBe(true);
  await expect.poll(async () => (await value('metadataAutoStatus', zipSelection))?.completed,
    { timeout: 90_000 }).toBe(files.length);
  await openSpaceNode(page, page.locator('.react-flow__node[data-id="' + targetId + '"]'));
  await expect(page.getByRole('navigation', { name: 'Metadata files' })).toBeVisible();
  await page.getByRole('button', { name: '01-archive.zip', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Selected file fields' });
  await inspector.getByRole('button', { name: 'Coverage', exact: true }).click();
  await expect(inspector.getByText(/fixture-oversized\.txt.*per-member expanded-byte limit/)).toBeVisible();
  await inspector.getByRole('button', { name: 'Embedded assets', exact: true }).click();
  await inspector.getByRole('button', { name: /fixture-oversized\.txt/ }).click();
  const selected = inspector.getByRole('region', { name: 'Selected embedded asset' });
  await expect(selected.getByText(/per-member expanded-byte limit/)).toBeVisible();
  await expect(selected.getByRole('button', { name: 'Export embedded asset' })).toHaveCount(0);
  const data = await value('datasetWorkbook', { projectId, nodeId: dataset });
  const rows = data.workbook.sheets.flatMap(sheet => sheet.rows.map(row => row.cells));
  assert(rows.some(row => row[1] === 'Deep' && row[2] === 'Structure issue' && row[3].startsWith('member_byte_limit')));
  await inspector.getByRole('button', { name: 'Raw tags', exact: true }).click();
  const raw = inspector.getByRole('region', { name: 'Raw metadata' });
  await raw.getByRole('button', { name: 'Export inspection summary' }).click();
  await expect(raw.getByRole('status')).toHaveText('Inspection summary exported.');
  const publicSummary = JSON.parse(await readFile(summaryPath, 'utf8'));
  assert(publicSummary.structureIssues.includes('member_byte_limit'));
  for (const publicValue of [data, publicSummary]) assert.doesNotMatch(JSON.stringify(publicValue), /fixture-oversized|remaining-budget/u);

  const evidence = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: sha(await readFile(executable)), pid,
    stayedOnSameCore: true, originalsPreserved: true, healthyAfterFailures: true,
    archiveReasons: ['member_byte_limit', 'total_expanded_byte_limit'],
    tiffReasons: ['tiff_ifd_table_truncated', 'tiff_ifd_cycle'], pdfReasons: findReasons(structure, 'PDF structure'),
    neutralPublicReasons: publicSummary.structureIssues };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
} catch (error) {
  if (app) {
    const page = await app.firstWindow();
    await writeFile(path.join(run, 'desktop-state.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  }
  throw error;
} finally {
  core.close();
  await app?.close();
}
