import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { encodePrivacyPdf } from '../apps/desktop/privacy-pdf.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources/bin/forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact installed or dev Core');
const parent = path.join(root, '.local/qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'pdf-parser-comparison-'));
const title = 'PDF parser comparison';
const project = path.join(run, title);
const exportPath = path.join(run, 'summary.json');
const readerEntry = path.join(run, 'workflow-pdf.html');
await writeFile(readerEntry, '<script type="module" src="reader-a.js"></script>');
process.env.FORGE_METADATA_PDF_RENDERER = readerEntry;
const core = new CoreClient(executable);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

const pages = [
  { width: 8, height: 5, widthMpt: 8_125, heightMpt: 5_375, pixels: Buffer.alloc(8 * 5 * 3, 31) },
  { width: 4, height: 7, widthMpt: 4_250, heightMpt: 7_125, pixels: Buffer.alloc(4 * 7 * 3, 89) },
];
const canonical = encodePrivacyPdf(pages);
const plan = Buffer.from(JSON.stringify(pages.map(({ pixels, ...box }) => ({ ...box, pixelSha256: sha(pixels) }))));
const length = Buffer.alloc(4);
length.writeUInt32BE(plan.length);
const verified = spawnSync(executable, ['--verify-privacy-pdf'], { input: Buffer.concat([length, plan, canonical]),
  windowsHide: true, encoding: 'utf8', timeout: 20_000 });
assert.equal(verified.status, 0, verified.stderr);
assert.equal(JSON.parse(verified.stdout).sha256, sha(canonical));

const mutate = (find, replacement) => {
  const offset = canonical.indexOf(find);
  assert(offset >= 0 && find.length === replacement.length);
  const bytes = Buffer.from(canonical);
  bytes.write(replacement, offset, 'ascii');
  return bytes;
};
const suspect = '02-understated.pdf';
const fixtures = {
  '01-strict.pdf': canonical,
  [suspect]: mutate('/Count 2 ', '/Count 1 '),
  '03-overstated.pdf': mutate('/Count 2 ', '/Count 3 '),
  '04-repeated-page.pdf': mutate('/Kids [3 0 R 6 0 R]', '/Kids [3 0 R 3 0 R]'),
  '05-page-box-limit.pdf': encodePrivacyPdf(Array.from({ length: 33 }, () => pages[0])),
};

let app;
try {
  const request = async (kind, args = {}) => {
    const result = await core.request({ kind, ...args });
    assert(result.ok, JSON.stringify(result.error));
    return result.value;
  };
  const before = await request('metadataReaderProfiles');
  await writeFile(readerEntry, '<script type="module" src="reader-b.js"></script>');
  const after = await request('metadataReaderProfiles');
  assert.notEqual(before.forensic, after.forensic);
  assert.equal(before.intelligence, after.intelligence);
  assert.equal(before.deep, after.deep);
  await request('createIn', { parent: run, title });
  const view = await request('view');
  const projectId = view.space.projectId;
  let revision = view.revision;
  async function apply(change) {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  }
  const add = async (kind, x) => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  };
  const directory = await add('directory', 0), targetId = await add('metadata', 310), dataset = await add('dataset', 620);
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: targetId, portId: 'metadata' }, target: { nodeId: dataset, portId: 'data' } });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  await core.close();
  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const background = await app.browserWindow(page);
  await background.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await background.dispose();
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
  const target = { projectId, targetId };
  let result;
  await expect.poll(async () => {
    const status = await value('metadataStatus', target);
    result = status.state === 'current' ? status.latest : undefined;
    return result?.itemCount;
  }, { timeout: 45_000 }).toBe(Object.keys(fixtures).length);
  const scan = { ...target, resultId: result.id };
  const { files } = await value('metadataFiles', { ...scan, offset: 0, limit: 20 });
  const selection = name => ({ ...scan, versionId: files.find(row => row.asset.name === name).asset.versionId });
  const reports = {};
  for (const [name, bytes] of Object.entries(fixtures)) {
    let report;
    await expect.poll(async () => {
      report = await value('metadataReport', { ...selection(name), reportKind: 'forensic' });
      return Boolean(report?.checks.some(check => check.name === 'PDF parser agreement'));
    }, { timeout: 100_000, message: name }).toBe(true);
    assert.equal(report.fileSha256, sha(bytes));
    assert.deepEqual(await readFile(path.join(project, name)), bytes);
    reports[name] = { tree: report.pdfPageTree, rendererPages: report.pdfLayers?.pages,
      status: report.checks.find(row => row.name === 'PDF parser agreement').status,
      disagreement: report.findings.filter(row => row.code === 'parserDisagreement'),
      declared: report.findings.find(row => row.code === 'pdfPageCountDeclarationMismatch')?.evidence };
  }
  assert.equal(reports['01-strict.pdf'].status, 'complete');
  assert.deepEqual(reports['01-strict.pdf'].tree.visibleBoxes, [[0, 0, 8.125, 5.375], [0, 0, 4.25, 7.125]]);
  assert.deepEqual(reports['01-strict.pdf'].disagreement, []);
  assert.deepEqual(reports[suspect].disagreement.map(row => [row.confidence, row.evidence]),
    [['observed', { metric: 'pageCount', pageTreeCount: 2, pdfJsCount: 1 }]]);
  assert.equal(reports[suspect].status, 'partial');
  assert.deepEqual(reports[suspect].declared, { declaredPageCount: 1, pageTreeCount: 2 });
  assert.deepEqual(reports['03-overstated.pdf'].declared, { declaredPageCount: 3, pageTreeCount: 2 });
  assert.deepEqual(reports['03-overstated.pdf'].disagreement, []);
  assert.equal(reports['04-repeated-page.pdf'].tree.coverage, 'partial');
  assert.equal(reports['04-repeated-page.pdf'].status, 'partial');
  assert.deepEqual(reports['04-repeated-page.pdf'].disagreement, []);
  assert.equal(reports['05-page-box-limit.pdf'].status, 'partial');
  assert.equal(reports['05-page-box-limit.pdf'].tree.pages, 33);
  assert.equal(reports['05-page-box-limit.pdf'].tree.visibleBoxes.length, 32);

  await openSpaceNode(page, page.locator(`.react-flow__node[data-id="${targetId}"]`));
  await page.getByRole('button', { name: suspect, exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Selected file fields' });
  await inspector.getByRole('button', { name: 'Privacy Risks', exact: true }).click();
  const risk = inspector.getByRole('listitem').filter({ hasText: 'Different results from the file parsers' });
  await expect(risk).toContainText('Observed');
  await risk.getByRole('button', { name: 'Review Forensic evidence' }).click();
  const forensic = inspector.getByRole('region', { name: 'Forensic analysis' });
  await expect(forensic.locator('summary').filter({ hasText: 'PDF parsers report different page counts' })).toBeVisible();
  await forensic.getByRole('button', { name: 'Export evidence summary' }).click();
  await expect(forensic.getByRole('status')).toHaveText('Evidence summary exported.');
  const data = await value('datasetWorkbook', { projectId, nodeId: dataset });
  const publicJson = await readFile(exportPath, 'utf8');
  assert.equal(JSON.parse(publicJson).kind, 'forensic');
  for (const product of [publicJson, JSON.stringify(data)]) {
    assert(!/pdfJsCount|pageTreeCount|visibleBoxes|declaredPageCount/u.test(product));
  }
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(reports, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, installed: Boolean(slot), fixtures: files.length,
    strictVerifierAccepted: true, observedPageCountDisagreement: true, boundedGeometry: true,
    publicEvidenceExcluded: true, sourcePreserved: true, rendererEntryChangeInvalidatesForensic: true }));
} finally {
  await core.close();
  await app?.close();
}
