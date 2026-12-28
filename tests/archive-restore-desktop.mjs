import assert from 'node:assert/strict';
import { link, lstat, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand, expectNoticeDetail, operationNotice } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'archive-restore-'));
const title = 'Archive restoration';
const source = path.join(run, title);
const delivery = path.join(run, 'Restored projects');
const assetSource = path.join(run, 'Imported.txt');
const content = 'Stored in the project asset registry.\n';
await mkdir(delivery);
await writeFile(assetSource, content);
const app = await _electron.launch({
  executablePath, args: [root],
  env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'profile') },
});

try {
  await app.evaluate(({ dialog }, locations) => {
    globalThis.restoreFixture = { parent: locations.delivery };
    dialog.showOpenDialog = async (_window, options) => {
      const restore = globalThis.restoreFixture;
      const selected = options.title === 'Open a Forge project archive' ? restore.archive
        : options.title === 'Choose a parent folder for the restored project' ? restore.parent
        : options.title === 'Import files into Space' ? locations.assetSource : locations.run;
      return selected ? { canceled: false, filePaths: [selected] } : { canceled: true, filePaths: [] };
    };
  }, { run, delivery, assetSource });
  const page = await app.firstWindow();
  const version = await app.evaluate(({ app }) => app.getVersion());
  const button = name => page.getByRole('button', { name, exact: true });
  const api = async method => page.evaluate(method => window.forge.project[method](), method);
  async function request(method) {
    const reply = await api(method);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  }
  const restore = () => chromeCommand(page, 'File', 'Restore Archive…');
  const selectRestore = (archive, parent = delivery) => app.evaluate((_, selection) => {
    globalThis.restoreFixture = selection;
  }, { archive, parent });

  await restore();
  await expect(button('Open project')).toBeEnabled();
  assert.equal((await api('view')).ok, false);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(title);
  await button('Create project').click();
  await expect(button('Import files')).toBeEnabled();
  await button('Import files').click();
  await expect.poll(async () => (await request('view')).space.nodes.some(node => node.content.kind === 'asset')).toBe(true);
  const imported = (await request('view')).space.nodes.find(node => node.content.kind === 'asset').content.asset;
  const importedName = 'asset-' + imported.versionId + '.txt';
  await link(path.join(source, 'assets', importedName), path.join(run, 'Asset alias.txt'));
  await mkdir(path.join(source, 'Media', 'Empty'), { recursive: true });
  await writeFile(path.join(source, 'Media', 'brief.txt'), 'Working file from the archive');
  await writeFile(path.join(source, '.project-info'), 'Hidden working file');
  const sourceHistory = path.join(source, '.history');
  await mkdir(sourceHistory);
  await writeFile(path.join(sourceHistory, 'previous.txt'), 'A previous history entry.\n');
  await chromeCommand(page, 'File', 'Archive');
  await expect(operationNotice(page, 'Archive', 'success')).toBeVisible();
  const createdHistory = (await readdir(sourceHistory)).filter(name => name.includes('_create-project-archive_'));
  assert.equal(createdHistory.length, 1);
  const creation = await readFile(path.join(sourceHistory, createdHistory[0]), 'utf8');
  assert(creation.includes(' — Manual — Create project archive — Success ['));
  assert(creation.endsWith(' — Forge ' + version + ' — Activated by: User\n'));
  const archive = path.join(source, '.archive', (await readdir(path.join(source, '.archive')))[0]);
  const archived = await request('view');
  const history = await request('history');
  const archiveBytes = await readFile(archive);

  const invalid = path.join(run, 'Damaged.zip');
  await writeFile(invalid, archiveBytes.subarray(0, -20));
  await selectRestore(invalid);
  await restore();
  await expectNoticeDetail(page, 'Restore archive', 'failed', 'ZIP');
  assert.deepEqual(await readdir(delivery), []);
  assert.equal((await request('view')).space.projectId, archived.space.projectId);

  await selectRestore(archive, source);
  await restore();
  await expectNoticeDetail(page, 'Restore archive', 'failed', 'outside an existing Forge project');
  assert.deepEqual(await readdir(delivery), []);

  await writeFile(path.join(source, 'Media', 'brief.txt'), 'Working file in the original');
  await selectRestore(archive);
  await restore();
  await expect(operationNotice(page, 'Restore archive', 'success')).toBeVisible();
  const restored = await request('view');
  assert.notEqual(restored.space.projectId, archived.space.projectId);
  assert.deepEqual({ ...restored, space: { ...restored.space, projectId: archived.space.projectId } }, archived);
  const withoutDigest = ({ digest: _digest, ...revision }) => revision;
  assert.deepEqual((await request('history')).map(withoutDigest), history.map(withoutDigest));
  const [folder] = await readdir(delivery);
  const copy = path.join(delivery, folder);
  const restoredHistory = path.join(copy, '.history');
  const historyEntries = await readdir(restoredHistory);
  assert.equal(historyEntries.length, 2);
  assert.equal(await readFile(path.join(restoredHistory, 'previous.txt'), 'utf8'), 'A previous history entry.\n');
  const receipt = historyEntries.find(name => name.includes('_restore-project-archive_'));
  assert(receipt);
  const restoration = await readFile(path.join(restoredHistory, receipt), 'utf8');
  assert(restoration.includes(' — Manual — Restore project archive — Success ['));
  assert(restoration.endsWith(' — Forge ' + version + ' — Activated by: User\n'));
  assert.deepEqual(await readdir(sourceHistory), [...createdHistory, 'previous.txt'].sort());
  assert.equal(await readFile(path.join(copy, 'Media', 'brief.txt'), 'utf8'), 'Working file from the archive');
  assert.equal(await readFile(path.join(copy, '.project-info'), 'utf8'), 'Hidden working file');
  assert.deepEqual(await readdir(path.join(copy, 'Media', 'Empty')), []);
  const asset = restored.space.nodes.find(node => node.content.kind === 'asset').content.asset;
  assert.equal(await readFile(path.join(copy, 'assets', 'asset-' + asset.versionId + '.txt'), 'utf8'), content);
  assert.equal((await lstat(path.join(copy, 'assets', importedName))).nlink, 1);
  assert.equal((await lstat(path.join(source, 'assets', importedName))).nlink, 2);
  assert.deepEqual(await readFile(archive), archiveBytes);

  const tabs = page.getByRole('group', { name: 'Open projects' }).locator('[data-project-tab]');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'page');
  await tabs.first().click();
  await expect.poll(async () => (await request('view')).space.projectId).toBe(archived.space.projectId);
  assert.equal(await readFile(path.join(source, 'Media', 'brief.txt'), 'utf8'), 'Working file in the original');
  await tabs.nth(1).click();
  await expect.poll(async () => (await request('view')).space.projectId).toBe(restored.space.projectId);
  await chromeCommand(page, 'File', 'Close All Projects');
  await expect(button('Open project')).toBeEnabled();
  await restore();
  await expect.poll(async () => (await readdir(delivery)).length).toBe(2);
  await expect(operationNotice(page, 'Restore archive', 'success')).toBeVisible();
  const reopened = await request('view');
  assert.notEqual(reopened.space.projectId, restored.space.projectId);
  assert.equal(reopened.space.title, title);
  console.log('PASS File Archive and Restore Archive preserve assets, history and working files, and open from the welcome screen.', run);
} finally {
  await app.close();
}
