import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'recent-project-actions-'));
const profile = path.join(run, 'Profile');
await mkdir(profile);
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
const call = async command => {
  const reply = await core.request(command);
  assert.ok(reply.ok, JSON.stringify(reply.error));
  return reply.value;
};
const exists = file => access(file).then(() => true, () => false);
const catalog = path.join(profile, 'recent-projects.json');
async function create(title) {
  const location = path.join(run, title);
  const result = await call({ kind: 'createIn', parent: run, title });
  await call({ kind: 'close' });
  return { id: result.space.projectId, title, directory: location, openedAt: new Date().toISOString() };
}

let app;
try {
  const keep = await create('Reusable project');
  const erase = await create('Delete test project');
  const gone = await create('Missing manifest');
  const broken = await create('Missing workspace');
  const moved = await create('Moved project');
  const elsewhere = path.join(run, 'Moved elsewhere');
  await rename(moved.directory, elsewhere);
  const different = await create('Different project');
  await rename(different.directory, moved.directory);
  await rename(path.join(gone.directory, '.forge', 'project.json'), path.join(run, 'manifest.bak'));
  await rename(path.join(broken.directory, '.forge', 'workspace.sqlite'), path.join(run, 'workspace.bak'));
  await writeFile(catalog, JSON.stringify({ version: 1, projects: [keep, erase, gone, broken, moved] }));

  const workingFile = path.join(erase.directory, 'work', 'source.txt');
  await mkdir(path.dirname(workingFile));
  await writeFile(workingFile, 'Project contents');
  const outside = path.join(run, 'Outside');
  await mkdir(outside);
  const outsideFile = path.join(outside, 'unrelated.txt');
  await writeFile(outsideFile, 'Outside project');
  await symlink(outside, path.join(erase.directory, 'External folder'), process.platform === 'win32' ? 'junction' : 'dir');

  app = await _electron.launch({ executablePath, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
  } });
  const page = await app.firstWindow();
  const version = await app.evaluate(({ app }) => app.getVersion());
  const recent = page.getByRole('region', { name: 'Recent projects' });
  const card = item => recent.getByRole('button', { name: item.title, exact: true });
  await expect(card(keep)).toBeVisible();
  await expect(card(erase)).toBeVisible();
  for (const entry of [gone, broken, moved]) await expect(card(entry)).toHaveCount(0);
  assert.equal(JSON.parse(await readFile(catalog, 'utf8')).projects.length, 5);
  const stale = await page.evaluate(id => window.forge.project.openRecent(id), moved.id);
  assert.equal(stale.error?.code, 'PROJECT_UNAVAILABLE');

  async function confirmWith(response) {
    await app.evaluate(({ dialog }, response) => {
      globalThis.lastProjectConfirm = undefined;
      dialog.showMessageBox = async (_window, options) => {
        globalThis.lastProjectConfirm = options;
        return { response };
      };
    }, response);
  }
  async function choose(item, action, response) {
    await confirmWith(response);
    await card(item).click({ button: 'right' });
    await page.getByRole('menu', { name: 'Project actions' }).getByRole('menuitem', { name: action, exact: true }).click();
    await expect.poll(() => app.evaluate(() => globalThis.lastProjectConfirm?.title)).toBe(action);
    return app.evaluate(() => globalThis.lastProjectConfirm);
  }
  const forget = 'Remove from recent projects';
  const deleteAction = 'Delete permanently';
  const removedHistory = path.join(keep.directory, '.history');
  for (const action of [forget, deleteAction]) {
    const confirmation = await choose(keep, action, 0);
    assert.deepEqual(confirmation.buttons, ['Cancel', action]);
    assert.equal(confirmation.defaultId, 0);
    assert.equal(confirmation.cancelId, 0);
    await expect(card(keep)).toBeEnabled();
    assert.equal(await exists(keep.directory), true);
    assert.equal(await exists(removedHistory), false);
  }
  await choose(keep, forget, 1);
  await expect(card(keep)).toHaveCount(0);
  assert.equal(await exists(path.join(keep.directory, '.forge', 'workspace.sqlite')), true);
  assert.ok(!JSON.parse(await readFile(catalog, 'utf8')).projects.some(item => item.id === keep.id));
  const [first] = await readdir(removedHistory);
  assert(first?.includes('_remove-from-recent_'));
  const removal = await readFile(path.join(removedHistory, first), 'utf8');
  assert(removal.includes(' — Manual — Remove from recent projects — Success ['));
  assert(removal.endsWith(' — Forge ' + version + ' — Activated by: User\n'));
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, keep.directory);
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('heading', { name: keep.title, exact: true })).toBeVisible();
  await chromeCommand(page, 'File', 'Projects');
  await expect(card(keep)).toBeVisible();

  // A second Core holding the writer lock must stop permanent deletion.
  await call({ kind: 'open', directory: erase.directory });
  const confirmation = await choose(erase, deleteAction, 1);
  assert.ok(confirmation.detail.includes(erase.directory));
  await expect(page.getByRole('region', { name: 'Recent projects' })).toBeVisible();
  await expect(card(erase)).toBeEnabled();
  assert.equal(await exists(workingFile), true);
  await call({ kind: 'close' });

  // Once confirmed with the project closed, erase every project file and leave junction targets intact.
  await choose(erase, deleteAction, 1);
  await expect(card(erase)).toHaveCount(0);
  assert.equal(await exists(erase.directory), false);
  assert.equal(await readFile(outsideFile, 'utf8'), 'Outside project');
  assert.ok(!(await readdir(run)).some(name => name.startsWith('.forge-deleting-')));
  await expect(card(keep)).toBeVisible();
  assert.equal(await exists(path.join(keep.directory, '.forge', 'workspace.sqlite')), true);
  await choose(keep, forget, 1);
  await expect(card(keep)).toHaveCount(0);
  await expect(page).toHaveTitle(/No project$/);
  assert.equal(await exists(path.join(keep.directory, '.forge', 'workspace.sqlite')), true);
  const entries = await readdir(removedHistory);
  assert.equal(entries.length, 2);
  assert(entries.every(name => name.includes('_remove-from-recent_')));
  console.log('Recent project filtering, both confirmations, re-open, writer lock and permanent deletion PASS.');
} finally {
  core.close();
  await app?.close();
}
