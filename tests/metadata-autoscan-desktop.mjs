import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import executablePath from 'electron';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'metadata-auto-'));
const title = 'Automatic Metadata Coverage';
const project = path.join(run, title);
const source = path.join(project, 'Reader.pdf');
const canary = 'ORIGINAL_PRIVATE_PAGE_NINE';
const replacement = 'REPLACED_PRIVATE_PAGE_NINE';
const verifiedOcr = process.env.FORGE_TEST_INSPECTION_OCR;
const runtime = path.join(run, 'reader-runtime');
if (verifiedOcr) await mkdir(runtime);
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
let app;

async function request(command) {
  const response = await core.request(command);
  assert(response.ok, JSON.stringify(response.error));
  return response.value;
}

async function writePdf(marker, scan) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= 9; index++) {
    const page = pdf.addPage([320, 240]);
    page.drawText(index === 9 ? marker : 'Technical page ' + index, { x: 25, y: 180, size: 12, font });
  }
  if (scan) pdf.addPage([512, 180]).drawImage(await pdf.embedPng(scan), { x: 0, y: 0, width: 512, height: 180 });
  await writeFile(source, await pdf.save());
}

try {
  await request({ kind: 'createIn', parent: run, title });
  const active = Array.from({ length: 8 }, () => request({ kind: 'view' }));
  const waiting = new AbortController();
  const canceled = core.whenAvailable(() => assert.fail('Canceled queued command was dispatched'), { signal: waiting.signal });
  waiting.abort();
  await assert.rejects(canceled, { name: 'AbortError' });
  await Promise.all(active);
  assert.equal(await core.whenAvailable(() => 'available'), 'available');
  const start = await request({ kind: 'view' });
  const projectId = start.space.projectId;
  let revision = start.revision;
  async function apply(change) {
    const result = await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } });
    revision = result.revision;
  }
  async function portal(name) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: name === 'metadata' ? 'Metadata' : name, position: { x: revision * 260, y: 0 },
      content: { kind: 'portal', typeId: 'forge.' + name, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
    return id;
  }
  const directory = await portal('directory');
  const targetId = await portal('metadata');
  const dataset = await portal('dataset');
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: targetId, portId: 'metadata' }, target: { nodeId: dataset, portId: 'data' } });
  core.close();

  app = await _electron.launch({ executablePath, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    ...(verifiedOcr && { FORGE_OBJECT_RUNTIME: runtime }),
  } });
  const page = await app.firstWindow();
  const scan = verifiedOcr ? Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 360;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, 1024, 360);
    context.fillStyle = 'black';
    context.font = 'bold 76px Arial';
    context.fillText('VISIBLE RECEIPT', 48, 153);
    return canvas.toDataURL('image/png').split(',')[1];
  }), 'base64') : undefined;
  await writePdf(canary, scan);
  const browserWindow = await app.browserWindow(page);
  await browserWindow.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await browserWindow.dispose();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  await expect(page.locator('.react-flow__node[data-id="' + targetId + '"]')).toContainText('Metadata Inspection');

  const target = { projectId, targetId };
  const value = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  async function current(previous) {
    let chosen;
    await expect.poll(async () => {
      const status = await value('metadataStatus', target);
      if (status.state !== 'current' || status.latest.id === previous) return false;
      const page = await value('metadataFiles', { ...target, resultId: status.latest.id, offset: 0, limit: 1 });
      const asset = page.files[0]?.asset;
      if (!asset) return false;
      chosen = { ...target, resultId: status.latest.id, versionId: asset.versionId };
      return true;
    }, { timeout: 45_000 }).toBe(true);
    return chosen;
  }
  async function finished(selection) {
    let status;
    await expect.poll(async () => {
      status = await value('metadataAutoStatus', selection);
      return status?.finished;
    }, { timeout: 75_000 }).toBe(true);
    assert.equal(status.completed, 1);
    assert.equal(status.stages.basic.status, 'ready');
    for (const name of ['deep', 'rawTags', 'structure', 'embeddedAssets', 'origin', 'forensic', 'intelligence', 'privacyRisk']) {
      assert(!['queued', 'running'].includes(status.stages[name].status), name);
    }
    return status;
  }

  const selected = await current();
  const checked = await finished(selected);
  const intelligence = await value('metadataReport', { ...selected, reportKind: 'intelligence' });
  assert(intelligence.units.some(item => item.location.page === 9 && item.text.includes(canary)));
  if (!scan) assert.deepEqual(intelligence.checks.find(item => item.name === 'PDF pages')?.coverage, {
    totalKnown: 9, visited: 9, textPages: 9, ocrAttempted: 0, ocrComplete: 0, unreadable: 0,
    ocrSkippedLimit: 0, ocrRasterFailed: 0, ocrNoResult: 0, pageLimitSkipped: 0, pageReadInterrupted: 0,
  });
  const data = await value('datasetWorkbook', { projectId, nodeId: dataset });
  assert(!JSON.stringify(data).includes(canary));
  assert(data.workbook.sheets.some(sheet => sheet.rows.some(row =>
    row.cells[1] === 'Intelligence' && row.cells[2] === 'Coverage')));
  if (scan) {
    assert(!intelligence.units.some(item => item.method === 'portableOcr'));
    const before = await value('metadataReport', { ...selected, reportKind: 'deep' });
    assert(before);
    const staged = path.join(run, 'staged-ocr');
    await cp(verifiedOcr, staged, { recursive: true, errorOnExist: true, force: false });
    await rename(staged, path.join(runtime, 'ocr'));
    const stale = await value('metadataReport', { ...selected, reportKind: 'intelligence' });
    assert.equal(stale, null);
    assert.equal(await value('metadataReport', { ...selected, reportKind: 'forensic' }), null);
    assert.deepEqual(await value('metadataReport', { ...selected, reportKind: 'deep' }), before);
    const pending = await value('datasetWorkbook', { projectId, nodeId: dataset });
    assert(pending.workbook.sheets.every(sheet => sheet.rows.every(row => !['Forensic', 'Intelligence'].includes(row.cells[1]))));
    await finished(selected);
    const refreshed = await value('metadataReport', { ...selected, reportKind: 'intelligence' });
    assert.equal(refreshed.source.sha256, intelligence.source.sha256);
    assert(refreshed.units.some(item => item.location.page === 10 && item.method === 'portableOcr'
      && /visible receipt/i.test(item.text)));
    assert.deepEqual(refreshed.checks.find(item => item.name === 'PDF pages')?.coverage, {
      totalKnown: 10, visited: 10, textPages: 9, ocrAttempted: 1, ocrComplete: 1, unreadable: 0,
      ocrSkippedLimit: 0, ocrRasterFailed: 0, ocrNoResult: 0, pageLimitSkipped: 0, pageReadInterrupted: 0,
    });
    const projected = await value('datasetWorkbook', { projectId, nodeId: dataset });
    assert(projected.workbook.sheets.some(sheet => sheet.rows.some(row => row.cells[1] === 'Intelligence')));
    assert(!JSON.stringify(projected).includes('VISIBLE RECEIPT'));
    assert.equal((await value('metadataStatus', target)).latest.id, selected.resultId);
  }
  const repeated = await value('metadataIntelligence', { ...selected, language: 'auto', transcribe: false, defaultProfile: true });
  assert(repeated.units.some(unit => unit.location.page === 9 && unit.text.includes(canary)));
  assert.equal(repeated.checks.find(check => check.name === 'PDF pages')?.coverage.visited, scan ? 10 : 9);
  if (scan) assert(repeated.units.some(unit => unit.location.page === 10 && unit.method === 'portableOcr'));

  await openSpaceNode(page, page.locator('.react-flow__node[data-id="' + targetId + '"]'));
  const panel = page.getByRole('region', { name: 'Metadata inspector' });
  await panel.getByRole('button', { name: 'Coverage', exact: true }).click();
  await expect(panel.getByRole('table', { name: 'Metadata analysis passes' })).toContainText('Intelligence');
  await panel.getByRole('button', { name: 'Privacy Risks', exact: true }).click();
  await expect(panel.getByRole('region', { name: 'Privacy risks' })).toContainText('Readable content');

  await writePdf(replacement, scan);
  const updated = await current(selected.resultId);
  assert.notEqual(updated.versionId, selected.versionId);
  await finished(updated);
  assert.equal(await value('metadataAutoStatus', selected), null);
  const next = await value('metadataReport', { ...updated, reportKind: 'intelligence' });
  assert(next.units.some(item => item.location.page === 9 && item.text.includes(replacement)));
  assert(next.units.every(item => !item.text.includes(canary)));
  await writeFile(path.join(run, 'observed.json'), JSON.stringify({ first: selected, second: updated, coverage: checked }, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, automaticPasses: true, sourceReplacement: true, restrictedDataset: true,
    pdfPages: scan ? 10 : 9, defaultRerunKeepsPdfBudget: true,
    ...(scan && { readerUpgrade: { sameSource: true, savedDeepReused: true, oldProjectionRemoved: true,
      portableOcrPage: 10 } }) }));
} finally {
  core.close();
  if (app) await app.close();
}
