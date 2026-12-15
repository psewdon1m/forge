import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';
import { oneWorksheetXlsx } from './document-fixtures.mjs';
import { assertSavedPreviewInPdf, reviewedWordFixture } from './word-preview-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact Windows candidate or dev Core');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-word-preview-'));
const title = 'Saved Workbook Preview';
const project = path.join(run, title);
const sources = path.join(project, 'sources');
const savedWorksheetPicture = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
const embeddedWorkbook = oneWorksheetXlsx('PRIVATE_EMBEDDED_WORKSHEET');
const files = {
  '01-embedded.docx': reviewedWordFixture({ reviewed: true, picture: 'saved', embeddedWorkbook, savedWorksheetPicture }),
  '02-reference.docx': reviewedWordFixture({ picture: 'drawing', savedWorksheetPicture }),
  '03-icon.docx': reviewedWordFixture({ reviewed: true, picture: 'icon', embeddedWorkbook, savedWorksheetPicture }),
  '04-legacy.csv': Buffer.concat([
    Buffer.from('e7e0e3eeebeee2eeea2cf4eef0ecf3ebe00af1f2f0eeeae0', 'hex'),
    Buffer.from(',"=SUM(2,3) <script>literal</script>"\n'),
  ]),
  '05-unicode.csv': Buffer.from('заголовок,формула\nстрока,"=SUM(2,3) <script>literal</script>"\n'),
};
const policy = { requireVerification: true, policyId: 'privacy.strict-raster.v1',
  policyDigest: 'd822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6' };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const core = new CoreClient(executable);
let app;

async function request(kind, options = {}) {
  const response = await core.request({ kind, ...options });
  assert(response.ok, JSON.stringify(response.error));
  return response.value;
}

try {
  await request('createIn', { parent: run, title });
  await mkdir(sources);
  await Promise.all(Object.entries(files).map(([name, bytes]) => writeFile(path.join(sources, name), bytes)));
  const start = await request('view');
  let revision = start.revision;
  async function apply(change) {
    revision = (await request('apply', { request: { change, baseRevision: revision, operationId: randomUUID() } })).revision;
  }
  async function portal(type, x, y, payload) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: type, position: { x, y }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
    } } });
    return id;
  }
  async function wire(nodeId, portId, targetId, input) {
    const id = randomUUID();
    await apply({ kind: 'connect', id, source: { nodeId, portId }, target: { nodeId: targetId, portId: input } });
    return id;
  }
  const input = await portal('directory', 0, 30, { folder: ['sources'] });
  const routes = [];
  for (const [index, mode] of ['safe', 'uncompromising'].entries()) {
    const cleaner = await portal('metadata-cleaner', 340, 270 * index, { config: { mode, cleanerOptionsSchemaVersion: 2 } });
    const saver = await portal('saver', 700, 270 * index, { config: { folder: mode, ...policy } });
    const linkId = await wire(input, 'files', cleaner, 'files');
    await wire(cleaner, 'files', saver, 'files');
    await wire(cleaner, 'signal', saver, 'trigger');
    routes.push({ cleaner, linkId, mode });
  }
  const targetId = routes[0].cleaner;
  const linked = await request('linkedAssets', { targetId, linkId: routes[0].linkId, offset: 0, limit: 12 });
  const source = linked.items.find(item => item.relativePath?.at(-1) === '01-embedded.docx' || item.name === '01-embedded.docx');
  assert(source, 'The Cleaner input includes the embedded workbook fixture');
  const sourceVersion = source.versionId;
  const destination = path.join(run, 'staged.docx');
  const staged = await request('stageCleanerDocument', { targetId, sourceVersion, destination });
  const stagedBytes = await readFile(destination);
  assert.equal(staged.sha256, sha(files['01-embedded.docx']));
  assert.equal(staged.stagedSha256, sha(stagedBytes));
  const parts = unzipSync(stagedBytes);
  assert.deepEqual(Buffer.from(parts['word/media/saved-worksheet.png']), savedWorksheetPicture);
  assert(!Object.keys(parts).some(name => /comments|embeddings/u.test(name)));
  core.close();

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
    } });
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(win => { win.show(); win.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await app.evaluate(({ app, dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    app.on('browser-window-created', (_event, renderer) => {
      renderer.webContents.once('did-finish-load', () => {
        if (renderer.webContents.getURL() === 'forge-app://renderer/docx-preview.html') renderer.setContentSize(1024, 700);
      });
    });
  }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  await page.evaluate(() => {
    window.cleanerQualification = [];
    window.forge.project.onWorkflow(event => {
      if (event.status?.state === 'error') window.cleanerQualification.push(event.status.detail);
    });
  });
  const digests = [];
  const outputs = ['file-0001.pdf', 'file-0002.pdf', 'file-0003.pdf', 'file-0004.pdf', 'file-0005.pdf'];
  for (const { cleaner, mode } of routes) {
    const result = await page.evaluate(input => window.forge.project.runWorkflow(input), {
      projectId: start.space.projectId, nodeId: cleaner,
    });
    assert(result.ok, JSON.stringify(result.error));
    if (result.value.failed) {
      const details = await page.evaluate(() => window.cleanerQualification);
      assert.fail('Cleaner ' + mode + ' failed: ' + JSON.stringify(details));
    }
    const publication = path.join(project, mode, 'publication');
    await expect.poll(() => readdir(publication).catch(() => []), { timeout: 45_000 }).toEqual(outputs);
    const [saved, reference, icon, legacy, unicode] = await Promise.all(outputs.map(name => readFile(path.join(publication, name))));
    await assertSavedPreviewInPdf(saved, reference);
    assert.deepEqual(icon, reference);
    assert.deepEqual(legacy, unicode);
    assert(!legacy.includes('<script>'));
    for (const forbidden of ['/EmbeddedFiles', '/Annots', 'PRIVATE_EMBEDDED_WORKSHEET', 'PRIVATE_OLE_TITLE']) {
      assert(!saved.includes(forbidden), forbidden);
    }
    digests.push(sha(saved));
  }
  assert.equal(digests[0], digests[1]);
  for (const [name, original] of Object.entries(files)) {
    assert.deepEqual(await readFile(path.join(sources, name)), Buffer.from(original));
  }
  const observation = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: sha(await readFile(executable)),
    matchingPublishedPdfSha256: digests[0], visibleSavedImage: true, visibleSavedIcon: true,
    embeddedWorkbookExcluded: true, legacyCsvMatchesUnicode: true, bothModes: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(observation, null, 2) + '\n');
  console.log(JSON.stringify(observation));
} finally {
  core.close();
  if (app) await app.close();
}
