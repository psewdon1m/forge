import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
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
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
let app;

async function request(command) {
  const response = await core.request(command);
  assert(response.ok, JSON.stringify(response.error));
  return response.value;
}

async function writePdf(marker) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= 9; index++) {
    const page = pdf.addPage([320, 240]);
    page.drawText(index === 9 ? marker : 'Technical page ' + index, { x: 25, y: 180, size: 12, font });
  }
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
  await writePdf(canary);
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
  } });
  const page = await app.firstWindow();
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
  assert.deepEqual(intelligence.checks.find(item => item.name === 'PDF pages')?.coverage, {
    totalKnown: 9, visited: 9, textPages: 9, ocrAttempted: 0, ocrComplete: 0, unreadable: 0,
  });
  const data = await value('datasetWorkbook', { projectId, nodeId: dataset });
  assert(!JSON.stringify(data).includes(canary));
  assert(data.workbook.sheets.some(sheet => sheet.rows.some(row =>
    row.cells[1] === 'Intelligence' && row.cells[2] === 'Automatic coverage')));
  await openSpaceNode(page, page.locator('.react-flow__node[data-id="' + targetId + '"]'));
  const panel = page.getByRole('region', { name: 'Metadata inspector' });
  await panel.getByRole('button', { name: 'Coverage', exact: true }).click();
  await expect(panel.getByRole('table', { name: 'Metadata analysis passes' })).toContainText('Intelligence');
  await panel.getByRole('button', { name: 'Privacy Risks', exact: true }).click();
  await expect(panel.getByRole('region', { name: 'Privacy risks' })).toContainText('Readable content');

  await writePdf(replacement);
  const updated = await current(selected.resultId);
  assert.notEqual(updated.versionId, selected.versionId);
  await finished(updated);
  assert.equal(await value('metadataAutoStatus', selected), null);
  const next = await value('metadataReport', { ...updated, reportKind: 'intelligence' });
  assert(next.units.some(item => item.location.page === 9 && item.text.includes(replacement)));
  assert(next.units.every(item => !item.text.includes(canary)));
  await writeFile(path.join(run, 'observed.json'), JSON.stringify({ first: selected, second: updated, coverage: checked }, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, automaticPasses: true, sourceReplacement: true, restrictedDataset: true, pdfPages: 9 }));
} finally {
  core.close();
  if (app) await app.close();
}
