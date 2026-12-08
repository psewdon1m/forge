import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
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
const run = await mkdtemp(path.join(parent, 'inspector-reader-'));
const title = 'Inspector reader coverage';
const project = path.join(run, title);
const program = path.join(run, 'EXIFTOOL_PRIVATE_PATH_CANARY.exe');
const summary = path.join(run, 'public-summary.json');
const png = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
process.env.FORGE_METADATA_EXIFTOOL = program;
let core = new CoreClient(executable), app;
const exiftool = report => report.extractors.find(reader => reader.tool === 'ExifTool');
const nativePng = report => report.structure.coverage.find(reader => reader.file === 'root' && reader.analyzer === 'PNG chunks');
const conflicts = report => report.checks.find(check => check.name === 'Metadata conflicts');

async function request(kind, fields = {}) {
  const reply = await core.request({ kind, ...fields });
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}

function assertMissing(deep, forensic) {
  assert.deepEqual(exiftool(deep), { tool: 'ExifTool', status: 'unavailable', reason: 'tool_missing' });
  assert.deepEqual(deep.structure.coverage.find(reader => reader.analyzer === 'ExifTool'), {
    file: 'root', analyzer: 'ExifTool', status: 'unavailable', reason: 'tool_missing',
  });
  assert.equal(nativePng(deep)?.status, 'complete');
  assert.equal(deep.fileSha256, sha(png));
  assert.equal(conflicts(forensic)?.reason, 'tool_missing');
  assert.equal(forensic.checks.find(check => check.name === 'Logical file end')?.status, 'complete');
}

const inspect = async targetId => request('runMetadata', { request: {
  targetId, operationId: randomUUID(), baseRevision: (await request('view')).revision,
} });

try {
  await request('createIn', { parent: run, title });
  const projectId = (await request('view')).space.projectId;
  await writeFile(path.join(project, '01-native.png'), png);
  await writeFile(path.join(project, '02-inapplicable.json'), '{"sample":"untouched"}');
  const apply = async change => request('apply', { request: {
    baseRevision: (await request('view')).revision, operationId: randomUUID(), change,
  } });
  async function portal(type, x) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: type, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  }
  const wire = (nodeId, portId, targetId, input) =>
    apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: targetId, portId: input } });
  const directory = await portal('directory', 20);
  const targetId = await portal('metadata', 310);
  const dataset = await portal('dataset', 620);
  await wire(directory, 'files', targetId, 'files');
  await wire(targetId, 'metadata', dataset, 'data');

  const first = await inspect(targetId);
  const selection = async (call, resultId, name) => {
    const { files } = await call('metadataFiles', { targetId, resultId, offset: 0, limit: 2 });
    const file = files.find(item => item.asset.name === name);
    assert(file, JSON.stringify({ name, files: files.map(item => item.asset.name) }));
    return { projectId, targetId, resultId, versionId: file.asset.versionId };
  };
  // The direct Core command does not accept projectId; the Desktop bridge does.
  const nativeId = ({ projectId: _, ...rest }) => rest;
  const original = nativeId(await selection(request, first.id, '01-native.png'));
  const missing = await request('metadataDeep', original);
  const missingForensic = await request('metadataForensic', original);
  assertMissing(missing, missingForensic);
  const text = nativeId(await selection(request, first.id, '02-inapplicable.json'));
  const jsonDeep = await request('metadataDeep', text);
  assert.deepEqual(exiftool(jsonDeep), { tool: 'ExifTool', status: 'notApplicable' });
  assert.equal(conflicts(await request('metadataForensic', text))?.reason, undefined);
  const initialProfiles = await request('metadataReaderProfiles');
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron,
    args: slot ? [] : [root], env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const browser = await app.browserWindow(page);
  await browser.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await browser.dispose();
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.project] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: files.summary });
  }, { project, summary });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  const value = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  };
  let latest;
  await expect.poll(async () => {
    const state = await value('metadataStatus', { projectId, targetId });
    latest = state.state === 'current' ? state.latest : undefined;
    return latest?.itemCount;
  }, { timeout: 45_000 }).toBe(2);
  const pngSelection = await selection((method, input) => value(method, { projectId, ...input }), latest.id, '01-native.png');
  let coverage;
  await expect.poll(async () => {
    coverage = await value('metadataAutoStatus', pngSelection);
    return coverage?.finished;
  }, { timeout: 90_000 }).toBe(true);
  assert.equal(coverage.stages.structure.status, 'ready');
  assert.equal(coverage.stages.rawTags.status, 'unavailable');
  assert.equal(coverage.stages.deep.status, 'partial');

  const savedDeep = await value('metadataReport', { ...pngSelection, reportKind: 'deep' });
  const savedForensic = await value('metadataReport', { ...pngSelection, reportKind: 'forensic' });
  assertMissing(savedDeep, savedForensic);
  await openSpaceNode(page, page.locator('.react-flow__node[data-id="' + targetId + '"]'));
  await page.getByRole('button', { name: '01-native.png', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Selected file fields' });
  await inspector.getByRole('button', { name: 'Coverage', exact: true }).click();
  await expect(inspector.getByText('File · ExifTool · Tool missing', { exact: true })).toBeVisible();
  await expect(inspector.getByText('File · PNG chunks · Complete', { exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: 'Forensic', exact: true }).click();
  await expect(inspector.getByText('Tool missing', { exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: 'Raw tags', exact: true }).click();
  const raw = inspector.getByRole('region', { name: 'Raw metadata' });
  await expect(raw.getByRole('region', { name: 'ExifTool', exact: true }).getByText('Tool missing', { exact: true })).toBeVisible();
  await raw.getByRole('button', { name: 'Export inspection summary' }).click();
  await expect(raw.getByRole('status')).toHaveText('Inspection summary exported.');
  const publicSummary = JSON.parse(await readFile(summary, 'utf8'));
  assert.deepEqual(publicSummary.readerIssues, [{ reader: 'ExifTool', reason: 'tool_missing' }]);
  const workbook = await value('datasetWorkbook', { projectId, nodeId: dataset });
  const rows = workbook.workbook.sheets.flatMap(sheet => sheet.rows).map(row => row.cells);
  for (const section of ['Deep', 'Forensic']) {
    assert(rows.some(row => row[1] === section && row[2] === 'Reader issue' && row[3] === 'ExifTool · tool_missing'), section);
  }
  for (const publicValue of [publicSummary, workbook]) {
    assert.doesNotMatch(JSON.stringify(publicValue), /EXIFTOOL_PRIVATE_PATH_CANARY/);
  }
  await app.close();
  app = undefined;

  await writeFile(program, 'This fixture is an existing file that cannot run.', { flag: 'wx' });
  core = new CoreClient(executable);
  await request('open', { directory: project });
  const refreshed = await request('metadataReaderProfiles');
  for (const reportKind of ['deep', 'forensic']) {
    assert.notEqual(refreshed[reportKind], initialProfiles[reportKind]);
    assert.equal(await request('metadataReport', { ...nativeId(pngSelection), reportKind }), null);
  }
  const failed = await request('metadataDeep', nativeId(pngSelection));
  assert.equal(exiftool(failed)?.status, 'error');
  assert.equal(exiftool(failed)?.reason, 'reader_failed');
  assert.equal(nativePng(failed)?.status, 'complete');
  const failedForensic = await request('metadataForensic', nativeId(pngSelection));
  assert.equal(conflicts(failedForensic)?.reason, 'reader_failed');
  assert.deepEqual(await readFile(path.join(project, '01-native.png')), png);

  const evidence = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: sha(await readFile(executable)),
    nativeSha256: sha(png), missing: exiftool(missing), unavailableReason: conflicts(missingForensic).reason,
    failed: exiftool(failed), inapplicable: exiftool(jsonDeep), coverage: coverage.stages,
    publicSummary, privateReaderPathExcluded: true, deepAndForensicInvalidated: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({ outcome: evidence.outcome, run, coreSha256: evidence.coreSha256,
    modes: ['missing', 'notApplicable', 'readerFailed'], automatic: true, publicData: true }));
} finally {
  core.close();
  await app?.close();
}
