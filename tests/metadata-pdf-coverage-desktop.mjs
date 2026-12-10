import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const coreExecutable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(coreExecutable, 'Use the installed candidate or set FORGE_DEV_CORE_EXECUTABLE to the active dev executable.');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'metadata-pdf-coverage-'));
const title = 'Metadata PDF Coverage';
const project = path.join(run, title);
const summaryFile = path.join(run, 'public-summary.json');
const canary = 'PRIVATE PDF CONTENT';
const core = new CoreClient(coreExecutable);

async function request(message) {
  const response = await core.request(message);
  assert(response.ok, JSON.stringify(response.error));
  return response.value;
}

async function createPdf(pageCount, scan) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const raster = scan && await pdf.embedPng(scan);
  for (let number = 1; number <= pageCount; number++) {
    const page = pdf.addPage([350, 170]);
    if (raster && number >= 3 && number <= 20) page.drawImage(raster, { x: 20, y: 35, width: 310, height: 101 });
    else page.drawText(`${canary} ${number}`, { x: 24, y: 112, size: 14, font });
  }
  return Buffer.from(await pdf.save());
}

let app;
try {
  await request({ kind: 'createIn', parent: run, title });
  const initial = await request({ kind: 'view' });
  const projectId = initial.space.projectId;
  let revision = initial.revision;
  async function apply(change) {
    revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
  }
  async function add(type, x) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: type, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  }
  const directory = await add('directory', 0);
  const targetId = await add('metadata', 310);
  const dataset = await add('dataset', 620);
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: targetId, portId: 'metadata' }, target: { nodeId: dataset, portId: 'data' } });
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const browser = await app.browserWindow(page);
  await browser.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await browser.dispose();
  const scan = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 130;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, 400, 130);
    context.fillStyle = 'black';
    context.font = 'bold 44px Arial';
    context.fillText('SCANNED TEXT', 20, 75);
    return canvas.toDataURL().split(',')[1];
  }), 'base64');
  const fixtures = [
    ['01-mixed.pdf', await createPdf(120, scan)],
    ['02-beyond-limit.pdf', await createPdf(133)],
    ['03-broken.pdf', Buffer.from('%PDF-1.7\ntruncated document\n')],
  ];
  for (const [name, bytes] of fixtures) await writeFile(path.join(project, name), bytes);
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.project] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: files.summaryFile });
  }, { project, summaryFile });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);

  const value = async (method, input) => {
    const response = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert(response.ok, JSON.stringify(response.error));
    return response.value;
  };
  const target = { projectId, targetId };
  let latest;
  await expect.poll(async () => {
    const status = await value('metadataStatus', target);
    latest = status.state === 'current' ? status.latest : undefined;
    return latest?.itemCount;
  }, { timeout: 45_000 }).toBe(fixtures.length);
  const { files } = await value('metadataFiles', { ...target, resultId: latest.id, offset: 0, limit: fixtures.length });
  const check = async name => {
    const asset = files.find(file => file.asset.name === name)?.asset;
    assert(asset, name);
    let report;
    await expect.poll(async () => {
      report = await value('metadataReport', { ...target, resultId: latest.id, versionId: asset.versionId, reportKind: 'intelligence' });
      return Boolean(report?.checks?.some(item => item.name === 'PDF pages'));
    }, { timeout: 120_000 }).toBe(true);
    const sha256 = createHash('sha256').update(await readFile(path.join(project, name))).digest('hex');
    assert.equal(report.source.sha256, sha256);
    assert.equal(sha256, createHash('sha256').update(fixtures.find(([file]) => file === name)[1]).digest('hex'));
    if (name === '01-mixed.pdf') {
      const pages = new Set(report.units.filter(unit => /scanned text/iu.test(unit.text)).map(unit => unit.location.page));
      assert.deepEqual([...pages], Array.from({ length: 16 }, (_, index) => index + 3));
    }
    return report.checks.find(item => item.name === 'PDF pages');
  };
  const [mixedName, limitedName, brokenName] = fixtures.map(([name]) => name);
  const mixed = await check(mixedName);
  const limited = await check(limitedName);
  const broken = await check(brokenName);
  assert.equal(mixed.status, 'partial');
  assert.deepEqual(mixed.coverage, { totalKnown: 120, visited: 120, textPages: 102, ocrAttempted: 16, ocrComplete: 16,
    unreadable: 0, ocrSkippedLimit: 2, ocrRasterFailed: 0, ocrNoResult: 0, pageLimitSkipped: 0, pageReadInterrupted: 0 });
  assert.equal(limited.status, 'partial');
  assert.deepEqual(limited.coverage, { totalKnown: 133, visited: 128, textPages: 128, ocrAttempted: 0, ocrComplete: 0,
    unreadable: 0, ocrSkippedLimit: 0, ocrRasterFailed: 0, ocrNoResult: 0, pageLimitSkipped: 5, pageReadInterrupted: 0 });
  assert.equal(broken.status, 'unreadable');
  assert.equal(broken.coverage.readIssue, 'readFailed');
  assert.equal(broken.coverage.visited, 0);
  assert.equal(broken.coverage.totalKnown, null);
  assert.equal(broken.coverage.pageLimitSkipped, null);
  assert.equal(broken.coverage.pageReadInterrupted, null);

  const data = await value('datasetWorkbook', { projectId, nodeId: dataset });
  const rows = data.workbook.sheets.flatMap(sheet => sheet.rows);
  const hasCount = (label, count) => rows.some(({ cells }) => cells[1] === 'Intelligence' && cells[2] === label && String(cells[3]) === count);
  assert(hasCount('Pages skipped at the OCR limit', '2'));
  assert(hasCount('Pages skipped at the scan limit', '5'));
  assert(rows.some(({ cells }) => cells[2] === 'PDF reader issue' && cells[3] === 'Reader could not finish'));
  assert(!/private pdf content|scanned text/iu.test(JSON.stringify(data)));
  await openSpaceNode(page, page.locator(`.react-flow__node[data-id="${targetId}"]`));
  await page.getByRole('button', { name: mixedName, exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Selected file fields' });
  await inspector.getByRole('button', { name: 'Intelligence', exact: true }).click();
  const panel = inspector.getByRole('region', { name: 'Intelligence analysis' });
  await panel.locator('summary').filter({ hasText: 'PDF pages' }).click();
  await expect(panel.getByText(/Skipped OCR on 2 pages because the attempt limit/)).toBeVisible();
  await panel.getByRole('button', { name: 'Export content analysis summary' }).click();
  await expect(panel.getByRole('status')).toHaveText('Content analysis summary exported.');
  const summary = JSON.parse(await readFile(summaryFile, 'utf8'));
  assert.equal(summary.kind, 'intelligence');
  assert(summary.counts.some(([name, count]) => name === 'pagesSkippedAtOcrLimit' && count === 2));
  assert(!/private pdf content|scanned text/iu.test(JSON.stringify(summary)));
  const evidence = { outcome: 'PASS', run, installed: Boolean(slot), mixed, limited, broken, privateTextExcludedFromPublicReports: true };
  await writeFile(path.join(run, 'observation.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  core.close();
  await app?.close();
}
