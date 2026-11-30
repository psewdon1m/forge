import { chromeCommand, openSettings, expectNoticeDetail } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'backup-ui-'));
const source = path.join(run, 'Backup test project');
const archive = path.join(run, 'fixture.zip');
const damaged = path.join(run, 'damaged.zip');

async function launch(profile) {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, profile) },
  });
  await app.evaluate(({ dialog }, paths) => {
    const { source, archive, run } = paths;
    globalThis.backupPicker = archive;
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: archive });
    dialog.showOpenDialog = async (_owner, request) => ({ canceled: false, filePaths: [
      request.title.startsWith('Choose a parent') ? run : request.properties.includes('openFile') ? globalThis.backupPicker
        : request.title === 'Choose where to create the project folder' ? run : source,
    ] });
  }, { source, archive, run });
  return app;
}

const value = reply => {
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
};
let original;
let originalHistory;
let app = await launch('Source profile');
const quote = 'Keep this explicit quote in the recovery fixture.';
try {
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Backup test project');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Backup test project' })).toBeVisible();
  const initial = value(await page.evaluate(() => window.forge.project.view()));
  await mkdir(path.join(source, 'Working', 'Empty'), { recursive: true });
  await writeFile(path.join(source, 'Working', 'brief.txt'), quote);
  await writeFile(path.join(source, '.env'), 'SYNTHETIC_TEST_SECRET=backup-test');
  const api = args => page.evaluate(async ([method, input]) => window.forge.project[method](input), args);
  const note = {
    id: randomUUID(), label: 'Quote', position: { x: 10, y: 20 }, content: { kind: 'note', text: quote },
  };
  value(await api(['apply', {
    projectId: initial.space.projectId, baseRevision: 0, operationId: randomUUID(), change: { kind: 'add', node: note },
  }]));
  value(await api(['saveViewport', { projectId: initial.space.projectId, viewport: { x: 5, y: 12, zoom: 1.2 } }]));
  // Reopen so the renderer adopts the revision written through IPC.
  await app.close();
  app = await launch('Source profile');
  const reopened = await app.firstWindow();
  await chromeCommand(reopened, 'File', 'Projects');
  await reopened.getByRole('button', { name: 'Backup test project' }).click();
  await expect(reopened.getByRole('heading', { name: 'Backup test project' })).toBeVisible();
  original = value(await reopened.evaluate(() => window.forge.project.view()));
  originalHistory = value(await reopened.evaluate(() => window.forge.project.history()));
  await openSettings(reopened, 'Storage & backups');
  await reopened.getByRole('button', { name: 'Export project', exact: true }).click();
  await expectNoticeDetail(reopened, 'Export project', 'success', 'Exported and verified revision 1');
  await chromeCommand(reopened, 'File', 'Close Project');
  await expect(reopened.getByRole('heading', { name: 'No project', exact: true })).toBeVisible();
  assert.equal((await reopened.evaluate(() => window.forge.project.view())).ok, false);
  await app.close();
  app = await launch('Source profile');
  const recentPage = await app.firstWindow();
  await chromeCommand(recentPage, 'File', 'Projects');
  await expect(recentPage.getByRole('button', { name: 'Archive project', exact: true })).toHaveCount(0);
  await recentPage.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: 'Backup test project' }).click();
  await expect(recentPage.getByRole('heading', { name: 'Backup test project' })).toBeVisible();
  assert.deepEqual(value(await recentPage.evaluate(() => window.forge.project.view())), original);
} finally {
  await app.close();
}

const bytes = await readFile(archive);
const archiveSha256 = createHash('sha256').update(bytes).digest('hex');
assert.equal(bytes.includes(Buffer.from('SYNTHETIC_TEST_SECRET')), false);
await writeFile(damaged, bytes.subarray(0, -12));
app = await launch('Clean profile');
let restored;
let restoredFolder;
try {
  const page = await app.firstWindow();
  await openSettings(page, 'Storage & backups');
  await expect(page.getByRole('button', { name: 'Export project', exact: true })).toBeDisabled();
  await app.evaluate((_, file) => { globalThis.backupPicker = file; }, damaged);
  await page.getByRole('button', { name: 'Inspect archive', exact: true }).click();
  await expectNoticeDetail(page, 'Inspect archive', 'failed', 'ZIP');
  await expect(page.getByRole('button', { name: 'Restore as copy' })).toHaveCount(0);
  await app.evaluate((_, file) => { globalThis.backupPicker = file; }, archive);
  await page.getByRole('button', { name: 'Inspect archive', exact: true }).click();
  await expect(page.getByText('Revision 1 · 1 files · 2 revisions · 0 analyses')).toBeVisible();
  await page.getByRole('button', { name: 'Restore as copy' }).click();
  await expectNoticeDetail(page, 'Restore project', 'success', 'Open the copy from Projects.');
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Backup test project' }).click();
  await expect(page.getByRole('heading', { name: 'Backup test project' })).toBeVisible();
  restored = value(await page.evaluate(() => window.forge.project.view()));
  assert.notEqual(restored.space.projectId, original.space.projectId);
  assert.deepEqual({ ...restored, space: { ...restored.space, projectId: original.space.projectId } }, original);
  const history = value(await page.evaluate(() => window.forge.project.history()));
  const withoutDigest = ({ digest: _digest, ...revision }) => revision;
  assert.deepEqual(history.map(withoutDigest), originalHistory.map(withoutDigest));
  restoredFolder = (await readdir(run)).find(name => name.startsWith('Forge restored '));
  assert.equal(await readFile(path.join(run, restoredFolder, 'Working', 'brief.txt'), 'utf8'), quote);
  assert.deepEqual(await readdir(path.join(run, restoredFolder, 'Working', 'Empty')), []);
  const manifest = JSON.parse(await readFile(path.join(run, restoredFolder, '.forge', 'project.json'), 'utf8'));
  assert.equal(manifest.sourceProjectId, original.space.projectId);
  await assert.rejects(readFile(path.join(run, restoredFolder, '.env')), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(source, 'Working', 'brief.txt'), 'utf8'), quote);
} finally {
  await app.close();
}
console.log(JSON.stringify({ outcome: 'PASS', run, archive, archiveSha256, restoredFolder, sourceProjectId: original.space.projectId, restoredProjectId: restored.space.projectId, revision: original.revision, originalPreserved: true, restoredInCleanProfile: true, corruptArchiveRejected: true, secretExcluded: true, closeAndReopen: true }, null, 2));
