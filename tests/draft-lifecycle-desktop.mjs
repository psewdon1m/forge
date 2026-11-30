import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { DraftProjects } from '../apps/desktop/draft-projects.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'draft-lifecycle-'));
const repository = path.join(run, 'Git fixture');
await mkdir(repository);
execFileSync('git', ['init', '--quiet', repository], { windowsHide: true });
const profile = path.join(run, 'Profile');
const image = path.join(root, 'tests/fixtures/forge-test-grid.png');
const temporary = new DraftProjects(profile);
let app;
let page;
async function launch() {
  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
  } });
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async (_window, options) => ({
      canceled: false, filePaths: [options.title.includes('Git working tree')
        ? paths.repository : options.properties.includes('openDirectory') ? paths.run : paths.image],
    });
  }, { run, image, repository });
  page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
}
const button = name => page.getByRole('button', { name, exact: true });
const dirty = () => page.getByRole('dialog', { name: 'Unsaved changes' });
const apply = async (name, input) => {
  const reply = await page.evaluate(([name, input]) => window.forge.project[name](input), [name, input]);
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
};
const view = () => apply('view');
const tabs = () => page.getByRole('group', { name: 'Open projects' });
async function draft() {
  await page.locator('.add-project').click();
  await expect.poll(async () => (await view()).temporary).toBe(true);
  const { space } = await view();
  await expect(tabs().getByRole('button', { name: space.title, exact: true })).toHaveAttribute('aria-current', 'page');
  const pid = await app.evaluate(() => process.pid);
  const session = path.join(temporary.root, (await readdir(temporary.root)).find(name => name.startsWith(pid + '-')));
  const directory = path.join(session, space.title);
  assert.equal(JSON.parse(await readFile(path.join(directory, '.forge', 'project.json'), 'utf8')).projectId, space.projectId);
  return { session, directory, title: space.title, id: space.projectId };
}
async function importAsset(draft) {
  await button('Import files').click();
  const card = page.locator('.react-flow__node').filter({ hasText: 'forge-test-grid.png' });
  await expect(card).toBeVisible();
  const node = (await view()).space.nodes.find(node => node.content.kind === 'asset');
  const preview = await apply('viewerAsset', { projectId: draft.id, nodeId: node.id, versionId: node.content.asset.versionId });
  assert.match(preview.src, /^forge-image:/);
  const staging = path.join(draft.session, '.staging', draft.id);
  assert((await readdir(staging)).some(name => name.startsWith('forge-open-')));
  return staging;
}
async function noProfileDrafts() {
  const entries = await readdir(profile);
  for (const entry of entries) assert(!/^(Draft Projects$|forge-open-|forge-edit-|git-bindings$)/.test(entry), entry);
}
const absent = directory => assert.rejects(stat(directory), { code: 'ENOENT' });
try {
  await launch();
  const empty = await draft();
  await button('Close ' + empty.title).click();
  await expect(page.getByRole('heading', { name: 'No project', exact: true })).toBeVisible();
  await absent(empty.directory);

  const kept = await draft();
  const publishStaging = await importAsset(kept);
  const git = { id: randomUUID(), label: 'Git', position: { x: 450, y: 0 }, content: {
    kind: 'portal', typeId: 'forge.git', schemaVersion: 1, plainId: randomUUID(), payload: '{}',
  } };
  await apply('apply', { projectId: kept.id, baseRevision: (await view()).revision, operationId: randomUUID(), change: { kind: 'add', node: git } });
  const binding = { projectId: kept.id, nodeId: git.id };
  assert.equal((await apply('gitBind', binding)).repositoryName, 'Git fixture');
  await noProfileDrafts();
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await page.keyboard.press('Control+s');
  const save = page.getByRole('dialog', { name: 'Save Project As' });
  await save.getByLabel('Project name').fill('Kept project');
  await save.getByRole('button', { name: 'Choose folder…' }).click();
  await expect(page.getByRole('heading', { name: 'Kept project', exact: true })).toBeVisible();
  assert.equal((await view()).space.projectId, kept.id);
  assert.equal((await apply('gitRead', binding)).repositoryName, 'Git fixture');
  await absent(kept.directory);
  await absent(publishStaging);
  const saved = path.join(run, 'Kept project');
  assert.equal((await readdir(path.join(saved, 'assets'))).length, 1);

  const discarded = await draft();
  const discardStaging = await importAsset(discarded);
  const site = { id: randomUUID(), label: 'Site', position: { x: 650, y: 0 }, content: {
    kind: 'portal', typeId: 'forge.site', schemaVersion: 1, plainId: randomUUID(),
    payload: JSON.stringify({ url: 'https://127.0.0.1:1/', reference: null }),
  } };
  await apply('apply', { projectId: discarded.id, baseRevision: (await view()).revision, operationId: randomUUID(), change: { kind: 'add', node: site } });
  const lease = randomUUID();
  await apply('siteAttach', { projectId: discarded.id, nodeId: site.id, lease });
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const site = window.contentView.children.find(child => child.webContents && child.webContents !== window.webContents);
    return site ? site.webContents.session.storagePath : 'waiting';
  })).toBeNull();
  await apply('siteDetach', lease);
  assert(!(await readdir(profile)).some(name => /^(Draft Projects$|forge-open-|forge-edit-)/.test(name)));
  await tabs().getByRole('button', { name: 'Kept project', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Kept project', exact: true })).toBeVisible();
  await chromeCommand(page, 'File', 'Close All Projects');
  await expect(dirty()).toBeVisible();
  await dirty().getByRole('button', { name: 'Close without saving' }).click();
  await expect(page.getByRole('heading', { name: 'No project', exact: true })).toBeVisible();
  await absent(discarded.directory);
  await absent(discardStaging);
  assert((await stat(saved)).isDirectory());

  const abandoned = await draft();
  const abandonedStaging = await importAsset(abandoned);
  const abandonedPid = await app.evaluate(() => process.pid);
  const exit = once(app.process(), 'exit');
  process.kill(abandonedPid);
  await exit;
  app = undefined;
  assert((await stat(abandonedStaging)).isDirectory());
  await launch();
  await absent(abandoned.session);
  assert(!(await readdir(profile)).some(name => /^(Draft Projects$|forge-open-|forge-edit-)/.test(name)));
  await expect(page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: 'Kept project', exact: true })).toBeVisible();

  const quitting = await draft();
  const quitExit = once(app.process(), 'exit');
  await chromeCommand(page, 'File', 'Quit');
  await quitExit;
  app = undefined;
  await absent(quitting.session);
  console.log('Draft disk isolation, Save As, bulk discard, shutdown and restart cleanup PASS.');
} finally {
  if (app && app.process().exitCode === null) await app.close();
}
