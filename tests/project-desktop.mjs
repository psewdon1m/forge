import { chromeCommand, isolateClipboard, operationNotice, expectNoticeDetail } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'project-'));
const title = 'Forge — Проверка проекта';
const project = path.join(run, title);

async function pointPicker(app, projectDirectory) {
  await app.evaluate(({ dialog }, locations) => {
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project],
    });
  }, { parent: path.dirname(projectDirectory), project: projectDirectory });
}

async function launch(profile = 'browser') {
  const app = await _electron.launch({
    executablePath,
    args: [root],
    env: {
      ...process.env,
      FORGE_QUALIFICATION: '1',
      FORGE_QUALIFICATION_DATA: path.join(run, profile),
    },
  });
  await pointPicker(app, project);
  await isolateClipboard(app);
  (await app.firstWindow()).setDefaultTimeout(20_000);
  return app;
}

const note = 'Заметка: остаётся после перезапуска.';
const view = page => page.evaluate(() => window.forge.project.view());
let app = await launch();
try {
  let page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(title);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('1 objects · 0 links')).toBeVisible();
  await expect(page.locator('.canvas').getByLabel('Note text')).toBeFocused();
  await page.getByLabel('Note text').fill('Initial saved note');
  await page.getByLabel('Note text').press('Control+s');
  await expect.poll(async () => (await view(page)).value?.space.nodes[0]?.content.text).toBe('Initial saved note');
  await page.getByLabel('Note text').fill(note);
  await page.getByLabel('Note text').press('Escape');
  const noteCard = page.locator('.react-flow__node:has(.note-card)');
  await expect(noteCard.locator('.card-body')).toHaveText(note);
  await expect(page.getByLabel('Note text')).toHaveCount(0);
  await noteCard.dblclick();
  const beforeSave = await view(page);
  const externalWriter = new DatabaseSync(path.join(project, '.forge', 'workspace.sqlite'));
  try {
    externalWriter.exec('BEGIN IMMEDIATE');
    await page.getByLabel('Note text').press('Control+s');
    await expect(operationNotice(page, 'Save', 'failed')).toBeVisible();
    await expect(page.getByLabel('Note text')).toHaveValue(note);
    assert.deepEqual(await view(page), beforeSave);
  } finally {
    externalWriter.close();
  }
  await page.getByLabel('Note text').press('Control+s');
  await expect(operationNotice(page, 'Save', 'success')).toBeVisible();
  await page.getByLabel('Note text').press('Escape');
  await expect(page.locator('.react-flow__node:has(.note-card)')).toBeFocused();
  await expect(page.getByText(note)).toBeVisible();
  await chromeCommand(page, 'Add object', 'Add checklist');
  await expect(page.getByText('2 objects · 0 links', { exact: true })).toBeVisible();
  await page.locator('.react-flow__node:has(.checklist-card) .card-head').dblclick();
  const plain = page.getByRole('region', { name: 'Checklist tasks' });
  await plain.getByLabel('New task').fill('Prepare the script');
  await plain.getByRole('button', { name: 'Add task' }).click();
  await plain.getByRole('checkbox', { name: 'Prepare the script' }).click();
  await expect(plain.getByRole('checkbox', { name: 'Prepare the script' })).toBeChecked();
  await expect(plain.getByText('1 of 1 complete')).toBeVisible();
  await expect(operationNotice(page, 'Save', 'success')).toBeVisible();
  await plain.getByLabel('New task').press('Escape');
  await expect(plain).toHaveCount(0);
  const beforeMove = await page.evaluate(() => window.forge.project.view());
  assert.equal(beforeMove.ok, true);
  const checklist = beforeMove.value.space.nodes.find(node => node.content.kind === 'portal');
  const card = page.locator('.react-flow__node[data-id="' + checklist.id + '"]');
  const bounds = await card.boundingBox();
  assert(bounds);
  await page.mouse.move(bounds.x + 50, bounds.y + 20);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 146, bounds.y + 84, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => {
    const current = await page.evaluate(() => window.forge.project.view());
    return current.value?.revision;
  }).toBe(beforeMove.value.revision + 1);
  const afterMove = await view(page);
  assert.equal(afterMove.ok, true);
  assert.notDeepEqual(afterMove.value.space.nodes.find(node => node.id === checklist.id).position, checklist.position);

  const noteId = afterMove.value.space.nodes.find(node => node.content.kind === 'note').id;
  await page.locator('.react-flow__node[data-id="' + noteId + '"]').click({ modifiers: ['Shift'] });
  await chromeCommand(page, 'Edit', 'Group');
  await expect(operationNotice(page, 'Group', 'success')).toBeVisible();
  const grouped = await view(page);
  assert.equal(grouped.value.space.groups.length, 1);
  assert.deepEqual(new Set(grouped.value.space.groups[0].members), new Set([noteId, checklist.id]));
  await page.locator('.canvas').press('ArrowRight');
  await expect.poll(async () => (await view(page)).value?.revision).toBe(grouped.value.revision + 1);
  const movedGroup = await view(page);
  for (const node of movedGroup.value.space.nodes) {
    const prior = grouped.value.space.nodes.find(item => item.id === node.id);
    assert.deepEqual(node.position, { x: prior.position.x + 16, y: prior.position.y });
  }
  await expect(operationNotice(page, 'Move', 'success')).toBeVisible();
  const groupBorder = () => page.locator('.react-flow__node[data-id="' + grouped.value.space.groups[0].id + '"] .space-group-top');
  const groupedBounds = await groupBorder().boundingBox();
  assert(groupedBounds);
  await page.mouse.move(groupedBounds.x + 44, groupedBounds.y + groupedBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(groupedBounds.x + 108, groupedBounds.y + groupedBounds.height / 2 + 32, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await view(page)).value?.revision).toBe(movedGroup.value.revision + 1);
  const draggedGroup = await view(page);
  const displacements = draggedGroup.value.space.nodes.map(node => {
    const prior = movedGroup.value.space.nodes.find(item => item.id === node.id);
    return { x: node.position.x - prior.position.x, y: node.position.y - prior.position.y };
  });
  assert.notDeepEqual(displacements[0], { x: 0, y: 0 });
  assert.deepEqual(displacements[0], displacements[1]);
  await chromeCommand(page, 'Edit', 'Copy');
  await expectNoticeDetail(page, 'Copy', 'success', '2 objects copied.');
  await chromeCommand(page, 'Edit', 'Paste');
  await expect(page.getByText('4 objects · 0 links')).toBeVisible();
  const pasted = await view(page);
  const originals = new Set([noteId, checklist.id]);
  const copies = pasted.value.space.nodes.filter(node => !originals.has(node.id));
  assert.equal(copies.length, 2);
  assert.equal(pasted.value.space.groups.length, 2);
  const originalPlain = grouped.value.space.nodes.find(node => node.id === checklist.id).content;
  const copyPlain = copies.find(node => node.content.kind === 'portal').content;
  assert.notEqual(copyPlain.plainId, originalPlain.plainId);
  assert.notEqual(JSON.parse(copyPlain.payload).items[0].id, JSON.parse(originalPlain.payload).items[0].id);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('2 objects · 0 links')).toBeVisible();
  const initial = await view(page);
  assert.equal(initial.value.canRedo, true);

  const second = await launch('second-browser');
  try {
    const otherPage = await second.firstWindow();
    await chromeCommand(otherPage, 'File', 'Projects');
    await otherPage.getByRole('button', { name: 'Open project' }).click();
    await expectNoticeDetail(otherPage, 'Project', 'failed', 'open in another writer');
  } finally {
    await second.close();
  }
  await app.close();

  app = await launch();
  page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  const recent = page.getByRole('region', { name: 'Recent projects' });
  await recent.getByRole('button', { name: title }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText(note)).toBeVisible();
  await expect(page.getByText('1 of 1 complete')).toBeVisible();
  const restored = await page.evaluate(() => window.forge.project.view());
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.value.space, initial.value.space);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByText('4 objects · 0 links')).toBeVisible();
  assert.deepEqual((await view(page)).value.space, pasted.value.space);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('2 objects · 0 links')).toBeVisible();
  const latest = await view(page);
  const manifest = JSON.parse(await readFile(path.join(project, '.forge', 'project.json'), 'utf8'));
  assert.equal(manifest.projectId, restored.value.space.projectId);
  const renameTitle = 'Переименованный проект';
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Current project name').fill(renameTitle);
  await page.getByRole('button', { name: 'Rename project' }).click();
  await expect(recent.getByRole('button', { name: renameTitle })).toBeVisible();
  const history = await page.evaluate(() => window.forge.project.history());
  assert.equal(history.ok, true);
  assert.ok(history.value.some(item => item.reason === 'renameProject'));
  const restoration = await page.evaluate(({ projectId, revision }) => window.forge.project.apply({
    projectId, operationId: crypto.randomUUID(), baseRevision: revision + 1,
    change: { kind: 'restoreRevision', revision },
  }), { projectId: manifest.projectId, revision: latest.value.revision });
  assert.equal(restoration.ok, true, JSON.stringify(restoration.error));
  const afterRestore = await page.evaluate(() => window.forge.project.view());
  assert.equal(afterRestore.ok, true);
  assert.equal(afterRestore.value.revision, latest.value.revision + 2);
  assert.deepEqual(afterRestore.value.space, initial.value.space);
  await app.close();

  const moved = path.join(run, 'Moved project');
  await rename(project, moved);
  app = await launch();
  page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Different project');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Different project' })).toBeVisible();
  // Recreate a stale recent item as a previous installation would leave it.
  await app.close();
  await rename(path.join(run, 'Different project'), project);
  const catalogPath = path.join(run, 'browser', 'recent-projects.json');
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  catalog.projects = catalog.projects.filter(item => item.id !== manifest.projectId);
  catalog.projects.push({ id: manifest.projectId, directory: project, title, openedAt: new Date().toISOString() });
  await writeFile(catalogPath, JSON.stringify(catalog));
  app = await launch();
  page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  const catalogReply = await page.evaluate(() => window.forge.project.recent());
  assert.equal(catalogReply.ok, true);
  assert.ok(!catalogReply.value.some(item => item.id === manifest.projectId));
  await expect(page.getByRole('region', { name: 'Recent projects' }).getByRole('button', { name: title })).toHaveCount(0);
  const stale = await page.evaluate(id => window.forge.project.openRecent(id), manifest.projectId);
  assert.equal(stale.error?.code, 'PROJECT_UNAVAILABLE');
  await pointPicker(app, moved);
  await page.getByRole('button', { name: 'Open project' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  const relocated = await page.evaluate(() => window.forge.project.view());
  assert.deepEqual(relocated, afterRestore);
  await groupBorder().click({ button: 'right', position: { x: 44, y: 4 } });
  await page.getByRole('menu', { name: 'Object actions' }).getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('0 objects · 0 links')).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('2 objects · 0 links')).toBeVisible();
  assert.deepEqual((await view(page)).value.space, afterRestore.value.space);
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({
    platform: process.platform,
    createThroughUi: true,
    editThroughUi: true,
    draftProtectedOnNavigation: true,
    draftAndRevisionSurviveDatabaseBusy: true,
    focusReturnsToSelection: true,
    secondWriterRejected: true,
    groupKeyboardMovePersisted: true,
    groupPointerDragPersisted: true,
    pastedGroupRegeneratedIds: true,
    redoAvailableAfterRestart: true,
    contextDeleteAndUndo: true,
    checklistPortalRoundTrip: true,
    movedPortalPositionPersisted: true,
    reopenAfterRestart: true,
    recentProjectAfterRestart: true,
    renameUpdatesCatalog: true,
    restoreCreatesNewRevision: true,
    relocatedProjectReopened: true,
    staleCatalogDoesNotOpenDifferentProject: true,
    stableIds: true,
    revision: afterRestore.value.revision,
  }, null, 2) + '\n');
  console.log('Desktop project persistence PASS. Evidence: ' + run);
} catch (error) {
  console.error('Desktop project persistence failed. Evidence: ' + run, error);
  throw error;
} finally {
  await app.close();
}
