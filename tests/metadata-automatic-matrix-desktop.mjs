import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { zipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { wavForSpeech } from '../apps/desktop/metadata-intelligence-content.mjs';
import { chromeCommand } from './chrome-command.mjs';
import { onePagePdf, oneParagraphDocx, oneWorksheetXlsx } from './document-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact Windows candidate or dev Core');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'inspector-automatic-matrix-'));
const title = 'Inspector automatic matrix';
const project = path.join(run, title);
const marker = 'PRIVATE_REVIEW_FLOOR';
const fixtures = {
  '01-document.pdf': onePagePdf(marker),
  '02-image.png': await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png')),
  '03-document.docx': oneParagraphDocx(marker),
  '04-sheet.xlsx': oneWorksheetXlsx(marker),
  '05-vector.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><text x="4" y="60">' + marker + '</text></svg>'),
  '06-scene.gltf': Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0 })),
  '07-archive.zip': Buffer.from(zipSync({ 'inner/notes.txt': Buffer.from(marker) })),
  '08-audio.wav': wavForSpeech(Buffer.alloc(32_000)),
  '09-video.mp4': await readFile(path.join(root, 'tests', 'fixtures', 'gallery-video', 'swatches-h264.mp4')),
  '10-unknown.bin': Buffer.from('ff4027e1090d2facc2', 'hex'),
  '11-notes.txt': Buffer.concat([Buffer.from(marker + '\n'), Buffer.from('cff0e8e2e5f20a', 'hex')]),
};
const stages = {
  basic: 'Basic', origin: 'Origin', deep: 'Deep', rawTags: 'Raw tags', structure: 'Structure',
  embeddedAssets: 'Embedded assets', forensic: 'Forensic', intelligence: 'Intelligence', privacyRisk: 'Privacy risks',
};
const terminal = new Set(['ready', 'partial', 'unavailable', 'failed', 'unsupported']);
const separateViews = {
  General: 'basic', Origin: 'origin', 'Raw tags': 'rawTags', Structure: 'structure',
  'Embedded assets': 'embeddedAssets', Forensic: 'forensic', Intelligence: 'intelligence', 'Privacy Risks': 'privacyRisk',
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const core = new CoreClient(executable);
let app;
let page;

async function request(kind, options = {}) {
  const reply = await core.request({ kind, ...options });
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}

try {
  await request('createIn', { parent: run, title });
  await Promise.all(Object.entries(fixtures).map(([name, bytes]) => writeFile(path.join(project, name), bytes)));
  const { space: { projectId }, revision: firstRevision } = await request('view');
  let revision = firstRevision;
  async function apply(change) {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  }
  async function portal(kind, x) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, position: { x, y: 0 }, label: kind, content: {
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
  core.close();

  const expectedProfile = path.join(slot ? path.dirname(installation) : run, 'Profile');
  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: expectedProfile,
    },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), expectedProfile);
  page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await window.dispose();
  await app.evaluate(({ dialog }, project) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);

  const value = async (method, input) => {
    const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  const target = { projectId, targetId };
  let summary;
  // A passive read of history cannot initiate the auto-scan.
  await expect.poll(async () => {
    [summary] = await value('metadataHistory', target);
    return summary?.summary.itemCount;
  }, { timeout: 45_000 }).toBe(Object.keys(fixtures).length);
  const selected = { ...target, resultId: summary.summary.id };
  const { files } = await value('metadataFiles', { ...selected, offset: 0, limit: 24 });
  assert.deepEqual(files.map(file => file.asset.name).sort(), Object.keys(fixtures));
  const legacy = files.find(file => file.asset.name === '11-notes.txt');
  assert.equal(legacy.issue, undefined);
  assert(legacy.inspection.fields.some(field => field.label === 'Encoding' && field.value === 'Windows-1251'));
  const selection = name => ({ ...selected, versionId: files.find(file => file.asset.name === name).asset.versionId });
  const statuses = name => value('metadataAutoStatus', selection(name));
  const queued = await statuses('11-notes.txt');
  assert(queued && Object.values(queued.stages).some(stage => stage.status === 'queued'), JSON.stringify(queued));

  await page.locator('.react-flow__node[data-id="' + targetId + '"] .card-head').dblclick();
  const fields = page.getByRole('region', { name: 'Selected file fields' });
  const chooseTab = name => fields.getByRole('button', { name, exact: true }).click();
  const chooseFile = name => page.getByRole('button', { name, exact: true }).click();
  await chooseFile('11-notes.txt');
  await chooseTab('Intelligence');
  await expect(fields.getByRole('status', { name: 'Intelligence status' })).toBeVisible();
  await expect(fields.getByRole('button', { name: 'Analyze content', exact: true })).toHaveCount(0);
  await chooseTab('Forensic');
  await expect(fields.getByRole('status', { name: 'Forensic status' })).toBeVisible();
  await expect(fields.getByRole('button', { name: 'Run forensic scan', exact: true })).toHaveCount(0);
  await chooseTab('Raw tags');
  await expect(fields.getByRole('status', { name: 'Raw tags status' })).toBeVisible();
  await expect(fields.getByRole('button', { name: 'Run Deep scan', exact: true })).toHaveCount(0);

  await expect.poll(async () => (await statuses('11-notes.txt'))?.completed, { timeout: 120_000 }).toBe(files.length);
  const matrix = {};
  for (const name of Object.keys(fixtures)) {
    const status = await statuses(name);
    assert.equal(status.finished, true, name);
    assert.deepEqual(Object.keys(status.stages).sort(), Object.keys(stages).sort(), name);
    matrix[name] = Object.fromEntries(Object.entries(status.stages).map(([kind, observation]) => {
      assert(terminal.has(observation.status), name + ' ' + kind + ' ' + observation.status);
      return [kind, observation.status];
    }));
    assert.equal(sha(await readFile(path.join(project, name))), sha(fixtures[name]), name);
  }
  for (const name of ['01-document.pdf', '03-document.docx', '04-sheet.xlsx', '05-vector.svg', '11-notes.txt']) {
    const report = await value('metadataReport', { ...selection(name), reportKind: 'intelligence' });
    assert(report?.units.some(unit => unit.text.includes(marker)), name);
    assert.equal(report.source.sha256, sha(fixtures[name]), name);
    if (name === '11-notes.txt') assert(report.units.some(unit => unit.text.includes('Привет')));
  }
  assert.equal(matrix['10-unknown.bin'].intelligence, 'unsupported');
  assert.equal(matrix['02-image.png'].structure, 'ready');
  assert(Object.values(matrix).some(states => new Set(Object.values(states)).size > 1));

  await chooseFile('02-image.png');
  for (const [tab, pass] of Object.entries(separateViews)) {
    await chooseTab(tab);
    await expect(fields.getByRole('status', { name: stages[pass] + ' status', exact: true }))
      .toContainText(new RegExp('^' + matrix['02-image.png'][pass], 'i'));
  }
  await chooseTab('Coverage');
  const coverage = fields.getByRole('table', { name: 'Metadata analysis passes' });
  for (const [pass, label] of Object.entries(stages)) {
    const row = coverage.getByRole('row').filter({ has: page.getByRole('rowheader', { name: label, exact: true }) });
    await expect(row.getByRole('cell').first()).toHaveText(new RegExp('^' + matrix['02-image.png'][pass] + '$', 'i'));
  }
  await chooseFile('10-unknown.bin');
  await chooseTab('Intelligence');
  await expect(fields.getByRole('status', { name: 'Intelligence status' })).toHaveText('Unsupported');
  await chooseFile('11-notes.txt');
  await expect(fields.getByRole('status', { name: 'Intelligence status' })).toHaveText('Ready');
  const data = await value('datasetWorkbook', { projectId, nodeId: dataset });
  assert(data.workbook.sheets.some(sheet => sheet.rows.some(row => row.cells[1] === 'Intelligence')));
  assert(!JSON.stringify(data).includes(marker));

  const result = { outcome: 'PASS', run, installed: Boolean(slot), profileIsolated: true, coreSha256: sha(await readFile(executable)),
    files: files.length, initialQueue: Object.fromEntries(Object.entries(queued.stages).map(([pass, entry]) => [pass, entry.status])),
    stageMatrix: matrix, separateViews: Object.keys(separateViews), originalsPreserved: true, windows1251Text: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} catch (error) {
  await page?.screenshot({ path: path.join(run, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  core.close();
  if (app) await app.close();
}
