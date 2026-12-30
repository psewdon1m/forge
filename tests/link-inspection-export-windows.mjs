import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import executablePath from 'electron';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { localReport, publicReport } from '../apps/desktop/link-report.mjs';
import { mergePage } from '../apps/desktop/link-page.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'link-export-'));
const title = 'Link Inspection';
const project = path.join(run, title);
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local/bin/forge-core.exe'));
let revision, app;
async function call(kind, args = {}) {
  const reply = await core.request({ kind, ...args }).catch(error => { throw new Error(kind, { cause: error }); });
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await call('apply', { request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function portal(type, x, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label: type, position: { x, y: 0 }, content: {
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
const connect = (nodeId, portId, target, input) => apply({ kind: 'connect', id: randomUUID(),
  source: { nodeId, portId }, target: { nodeId: target, portId: input } });
const matrix = sheet => sheet.columns.length ? [sheet.columns.map(c => c.name), ...sheet.rows.map(r => r.cells)] : [];
const readDelimited = (bytes, delimiter) => bytes.toString('utf8').split('\r\n').filter(Boolean).map(line =>
  line.slice(1, -1).split('"' + delimiter + '"').map(text => text.replaceAll('""', '"')));
const safe = data => assert.doesNotMatch(JSON.stringify(data), /hidden-value|private-path|data:image|https:\/\//);

try {
  await call('createIn', { parent: run, title });
  revision = (await call('view')).revision;
  const signal = await portal('signal-button', 0, { config: { mode: 'manual' } });
  const inspection = await portal('link-inspection', 270);
  const dataset = await portal('dataset', 530, { workbook: { title: 'Links', sheets: [] } });
  const saver = await portal('saver', 790, { config: { folder: 'reports' } });
  await connect(inspection, 'report', dataset, 'data');
  await connect(signal, 'signal', dataset, 'trigger');
  await connect(dataset, 'files', saver, 'files');
  await connect(dataset, 'signal', saver, 'trigger');
  const { sourceRevision } = await call('linkInspectionInputs', { id: inspection });
  const row = localReport('https://example.org/private-path?token=hidden-value#private', { expected: 'other.example' });
  const summary = publicReport(row);
  const legacy = { ...summary };
  delete legacy.detail;
  await apply({ kind: 'editLinkInspection', id: inspection, report: { sourceRevision, rows: [legacy] } });
  const old = (await call('datasetWorkbook', { nodeId: dataset })).workbook;
  assert.equal(old.sheets.length, 1);
  assert.equal(old.sheets[0].columns.length, 5);
  const rejected = await core.request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(),
    change: { kind: 'editLinkInspection', id: inspection, report: { sourceRevision, rows: [
      { ...summary, detail: { ...summary.detail, source: 'hidden-value' } },
    ] } } } });
  assert.equal(rejected.ok, false);
  row.coverage = 'Incomplete';
  row.finalHost = 'example.org';
  row.httpStatus = 200;
  row.mime = 'text/html';
  row.network = [{ id: 1, request: 1, hop: 0, host: 'example.org', type: 'mainFrame', method: 'GET',
    blocked: false, reason: '', transport: 'completed', status: 200, relation: 'same_origin', elapsed: 5 }];
  row.redirects = [{ id: 1, host: 'example.org', blocked: false, committed: true, status: 302, kind: 'http' }];
  mergePage(row, { forms: 1, fields: 2, scripts: 1, frames: 0, readFrames: 0, passwords: 1, codes: 0, downloads: 0,
    images: 1, links: [{ href: 'https://example.org/private-path.xpi', download: false }], actionHosts: ['other.example'],
    unique: 1, foreignPassword: true, insecureForm: false, refresh: false, command: false, scare: false, impersonation: false }, 950);
  row.qr = { count: 1, sameObject: true, sameUrl: false };
  row.catalog = { matches: true, identityConflict: false, matchPatterns: 2, apiPermissionNames: 4, broadScope: true, declaredCollection: ['none'] };
  row.repository = { files: ['README.md'], hooks: 1, commands: 1, links: 4, codeLinks: 1, partial: true };
  const report = publicReport(row);
  safe(report);
  await apply({ kind: 'editLinkInspection', id: inspection, report: { sourceRevision, rows: [report] } });
  const { workbook, sourceRevision: current } = await call('datasetWorkbook', { nodeId: dataset });
  safe(workbook);
  const sheets = workbook.sheets.filter(sheet => sheet.columns.length);
  assert.equal(sheets.length, 12);
  for (const [index, sheet] of workbook.sheets.entries()) {
    if (!sheet.columns.length) continue;
    for (const suffix of ['csv', 'tsv']) {
      const destination = path.join(run, index + '.' + suffix);
      await call('exportWorkbook', { nodeId: dataset, sourceRevision: current, sheet: index, destination });
      const cells = readDelimited(await readFile(destination), suffix === 'csv' ? ',' : '\t');
      assert.deepEqual(cells, matrix(sheet), sheet.name + ' ' + suffix);
    }
  }
  const destination = path.join(run, 'inspection.xlsx');
  await call('exportWorkbook', { nodeId: dataset, sourceRevision: current, sheet: 0, destination });
  const { workbook: restored } = await call('datasetRead', { path: destination });
  for (const sheet of sheets) {
    const opened = restored.sheets.find(item => item.name === sheet.name);
    assert.deepEqual(opened.rows.map(r => r.cells), matrix(sheet), sheet.name + ' XLSX');
  }
  await core.close();
  app = await _electron.launch({ executablePath, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.getByRole('button', { name: 'Send signal', exact: true }).click();
  const directory = path.join(project, 'reports');
  await expect.poll(() => readdir(directory).then(files => files.length, () => 0), { timeout: 20000 }).toBe(workbook.sheets.length);
  const files = (await readdir(directory)).sort();
  for (const [index, sheet] of workbook.sheets.entries()) {
    const cells = readDelimited(await readFile(path.join(directory, files[index])), ',');
    assert.deepEqual(cells, matrix(sheet), sheet.name + ' signal');
  }
  console.log(JSON.stringify({ run, sheets: sheets.length, columns: sheets.reduce((n, sheet) => n + sheet.columns.length, 0),
    exported: ['CSV', 'TSV', 'XLSX', 'Signal'], legacy: true, unsafeFieldRejected: true }));
} finally {
  await app?.close();
  await core.close();
}
