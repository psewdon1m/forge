import { chromeCommand } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import executablePath from 'electron';

const workspace = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(workspace, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'git-'));
const repository = path.join(run, 'Fixture worktree');
const project = path.join(run, 'Git qualification');
const archive = path.join(run, 'project.zip');
const file = path.join(repository, 'changes.txt');
await mkdir(repository);

function git(...args) {
  return execFileSync('git', ['--no-pager', '-c', 'user.name=Native fixture', '-c', 'user.email=native@example.invalid',
    '-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false', '-C', repository, ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
git('init', '--initial-branch=main');
await writeFile(file, 'base\n');
await writeFile(path.join(repository, '.gitattributes'), '*.txt filter=forge-fixture\n');
git('add', '--', '.gitattributes', 'changes.txt');
git('commit', '-m', 'Base commit');
git('switch', '-c', 'feature');
await writeFile(file, 'feature\n');
git('add', '--', 'changes.txt');
git('commit', '-m', 'Feature commit');
const featureHead = git('rev-parse', 'HEAD');
git('switch', 'main');
const baseHead = git('rev-parse', 'HEAD');
const hook = '#!/bin/sh\nprintf triggered > forge-hook-marker\nexit 23\n';
await Promise.all([
  writeFile(path.join(repository, '.git', 'hooks', 'pre-commit'), hook),
  writeFile(path.join(repository, '.git', 'hooks', 'post-checkout'), hook),
]);
git('config', '--local', 'filter.forge-fixture.clean', 'false');
git('config', '--local', 'filter.forge-fixture.smudge', 'false');
git('config', '--local', 'filter.forge-fixture.required', 'true');
git('config', '--local', 'diff.external', 'false');

async function launch(profile) {
  const app = await _electron.launch({
    executablePath, args: [workspace], timeout: 20_000,
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, profile) },
  });
  await app.evaluate(({ dialog }, archive) => {
    globalThis.gitSelection = [];
    dialog.showOpenDialog = async () => ({ canceled: !globalThis.gitSelection.length, filePaths: globalThis.gitSelection });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: archive });
  }, archive);
  return app;
}
const select = (app, ...files) => app.evaluate((_, files) => { globalThis.gitSelection = files; }, files);
const button = (area, name) => area.getByRole('button', { name, exact: true });
const request = (page, method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
function value(reply) {
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}
const view = page => request(page, 'view').then(value);

async function checkHidden(page, nodeId) {
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();
  await expect(page.locator(`.react-flow__node[data-id="${nodeId}"]`)).toHaveCount(0);
}

let app;
try {
  app = await launch('Default profile');
  let page = await app.firstWindow();
  await select(app, run);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Git qualification');
  await button(page, 'Create project').click();
  await button(page, 'New node').click();
  const menu = page.getByRole('menu', { name: 'New node' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /^(Recent: )?(Git|Translation Trainer)$/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const initial = await view(page);
  const node = { id: randomUUID(), label: 'Git', position: { x: 100, y: 100 },
    content: { kind: 'portal', typeId: 'forge.git', plainId: randomUUID(), schemaVersion: 1, payload: '{}' } };
  value(await request(page, 'apply', { projectId: initial.space.projectId, baseRevision: initial.revision,
    operationId: randomUUID(), change: { kind: 'add', node } }));
  const original = await view(page);
  const card = { projectId: original.space.projectId, nodeId: node.id };
  await checkHidden(page, card.nodeId);
  const read = () => request(page, 'gitRead', card).then(value);
  const mutate = async action => value(await request(page, 'gitMutate', { ...card, action, revision: (await read()).revision }));
  const diff = async side => value(await request(page, 'gitDiff', { ...card, side, path: 'changes.txt', revision: (await read()).revision }));
  assert.equal(value(await request(page, 'gitRead', { ...card, repository })), null);
  await select(app, project);
  assert.equal((await request(page, 'gitBind', card)).error.code, 'GIT_REPOSITORY');
  await select(app, repository);
  assert.equal(value(await request(page, 'gitBind', card)).repositoryName, 'Fixture worktree');
  assert.equal((await read()).head, baseHead);
  assert.equal((await request(page, 'gitRead', { ...card, projectId: randomUUID() })).error.code, 'PROJECT_CHANGED');

  await writeFile(file, 'approved from Forge\n');
  const dirty = await read();
  assert.equal(dirty.entries.find(item => item.path === 'changes.txt').unstaged, 'modified');
  assert.match((await diff('unstaged')).text, /\+approved from Forge/);
  const stage = { kind: 'stage', path: 'changes.txt' };
  assert.equal((await mutate(stage)).entries.find(item => item.path === 'changes.txt').staged, 'modified');
  assert.match((await diff('staged')).text, /-base/);
  const stale = await request(page, 'gitMutate', { ...card, action: { kind: 'stage', path: 'changes.txt' }, revision: dirty.revision });
  assert.equal(stale.error.code, 'GIT_CHANGED');
  assert.equal((await mutate({ ...stage, kind: 'unstage' })).entries.find(item => item.path === 'changes.txt').unstaged, 'modified');
  await mutate(stage);
  const committed = await mutate({ kind: 'commit', authorName: 'Forge fixture', authorEmail: 'forge@example.invalid', message: 'Reviewed commit' });
  assert.equal(committed.history[0].subject, 'Reviewed commit');
  assert.equal(committed.entries.length, 0);
  const committedHead = git('rev-parse', 'HEAD');
  assert.notEqual(committedHead, baseHead);
  assert.equal(git('log', '-1', '--format=%s%n%an%n%ae'), 'Reviewed commit\nForge fixture\nforge@example.invalid');
  assert.equal(git('show', 'HEAD:changes.txt'), 'approved from Forge');

  assert.equal((await mutate({ kind: 'switchBranch', branch: 'feature' })).head, featureHead);
  assert.equal(await readFile(file, 'utf8'), 'feature\n');
  await assert.rejects(readFile(path.join(repository, 'forge-hook-marker')), { code: 'ENOENT' });

  git('config', '--local', '--unset', 'filter.forge-fixture.required');
  git('config', '--local', '--unset', 'filter.forge-fixture.clean');
  git('config', '--local', '--unset', 'filter.forge-fixture.smudge');
  assert.throws(() => git('merge', 'main'), error => error.status === 1);
  const conflicted = await readFile(file, 'utf8');
  assert.match(conflicted, /<<<<<<< HEAD/);
  const conflictState = value(await request(page, 'gitRead', card));
  assert.equal(conflictState.conflicted, true);
  const indexPath = path.join(repository, '.git', 'index');
  const conflictIndex = await readFile(indexPath);
  const blocked = await request(page, 'gitMutate', { ...card, action: { kind: 'switchBranch', branch: 'main' }, revision: conflictState.revision });
  assert.equal(blocked.error.code, 'GIT_CONFLICT');
  assert.equal(await readFile(file, 'utf8'), conflicted);
  assert.deepEqual(await readFile(indexPath), conflictIndex);
  assert.equal(git('rev-parse', 'HEAD'), featureHead);
  git('merge', '--abort');

  const after = await view(page);
  assert.equal(after.revision, original.revision, 'external Git writes do not create Forge timeline revisions');
  assert.deepEqual(JSON.parse(after.space.nodes.find(node => node.id === card.nodeId).content.payload), {});
  value(await request(page, 'exportBackup', { projectId: card.projectId, baseRevision: after.revision }));
  await app.close();
  app = await launch('Default profile');
  page = await app.firstWindow();
  await select(app, project);
  await chromeCommand(page, 'File', 'Projects');
  await button(page, 'Open project').click();
  await checkHidden(page, card.nodeId);
  assert.equal((await read()).head, featureHead);
  assert.equal((await read()).entries.length, 0);
  await app.close();

  app = await launch('Restored profile');
  page = await app.firstWindow();
  await select(app, archive);
  const inspected = value(await request(page, 'inspectBackup'));
  await select(app, run);
  const restored = value(await request(page, 'restoreBackup', inspected.token));
  await select(app, path.join(run, restored.folder));
  await chromeCommand(page, 'File', 'Projects');
  await button(page, 'Open project').click();
  await expect(page.getByRole('heading', { name: 'Git qualification', exact: true })).toBeVisible();
  const recovered = await view(page);
  const recoveredGit = recovered.space.nodes.find(node => node.content.typeId === 'forge.git');
  assert.notEqual(recovered.space.projectId, card.projectId);
  const restoredCard = { projectId: recovered.space.projectId, nodeId: recoveredGit.id };
  await checkHidden(page, recoveredGit.id);
  assert.equal(value(await request(page, 'gitRead', restoredCard)), null);
  await select(app, repository);
  assert.equal(value(await request(page, 'gitBind', restoredCard)).head, featureHead);
  value(await request(page, 'gitUnbind', restoredCard));
  assert.equal(value(await request(page, 'gitRead', restoredCard)), null);
  assert.equal(git('rev-parse', 'HEAD'), featureHead);

  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    outcome: 'PASS', baseHead, committedHead, featureHead,
    nativeDirectorySelectionRequired: true, phaseDiffsVerified: true, staleRevisionDenied: true,
    stageUnstageCommitAndCheckoutVerified: true, localHookAndFiltersBypassed: true,
    conflictIndexAndWorktreePreserved: true, reopenedSameDeviceBinding: true,
    restoredCardRequiredNewBinding: true, disconnectedWithoutMutatingRepository: true, legacyCardHidden: true,
  }, null, 2) + '\n');
  console.log('Git Desktop PASS. Evidence: ' + run);
} finally {
  await app?.close();
}
