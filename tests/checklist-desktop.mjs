import { chromeCommand } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'checklist-ui-'));
const directory = path.join(run, 'Shoot checklist');

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') },
  });
  await app.evaluate(({ dialog }, locations) => {
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project],
    });
  }, { parent: run, project: directory });
  return app;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const plain = page => page.getByRole('region', { name: 'Checklist tasks', exact: true });
const invoke = async (page, name, data) => page.evaluate(([name, data]) => window.forge.project[name](data), [name, data]);
function value(reply) {
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(page, change) {
  const view = value(await invoke(page, 'view'));
  return value(await invoke(page, 'apply', {
    projectId: view.space.projectId, baseRevision: view.revision, operationId: randomUUID(), change,
  }));
}

let app = await launch();
let nodeId;
let projectId;
let beforeRestart;
const screenshot = path.join(run, 'checklist.png');
try {
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Shoot checklist');
  await button(page, 'Create project').click();
  await chromeCommand(page, 'Add object', 'Add checklist');
  await expect(page.getByText('1 objects · 0 links')).toBeVisible();
  ({ space: { projectId, nodes: [{ id: nodeId }] } } = value(await invoke(page, 'view')));
  const card = page.locator('.react-flow__node[data-id="' + nodeId + '"]');
  await expect(card).toBeVisible();
  await card.press('Enter');
  await expect(page.locator('.canvas').getByRole('region', { name: 'Checklist tasks' })).toBeVisible();
  await expect(page.locator('.plain-workbench')).toHaveCount(0);
  await expect(plain(page).getByLabel('New task')).toBeFocused();
  await plain(page).getByLabel('New task').fill('Discard this task draft');
  await plain(page).getByLabel('New task').press('Escape');
  await expect(plain(page)).toHaveCount(0);
  await card.locator('.card-head').dblclick();
  await expect(plain(page).getByLabel('New task')).toHaveValue('Discard this task draft');
  await plain(page).getByLabel('New task').clear();
  const emptyHeight = await card.locator('.card').evaluate(node => node.offsetHeight);
  for (const task of ['Set key light', 'Check white balance']) {
    await plain(page).getByLabel('New task').fill(task);
    await button(plain(page), 'Add task').click();
    await expect(plain(page).getByRole('checkbox', { name: task })).toBeVisible();
  }
  await expect(plain(page).getByLabel('New group')).toHaveCount(0);
  assert((await card.locator('.card').evaluate(node => node.offsetHeight)) > emptyHeight);
  await expect(card.locator('.inline-checklist')).toHaveCSS('overflow-y', 'visible');
  const editCheckbox = plain(page).getByRole('checkbox', { name: 'Set key light' });
  await editCheckbox.click();
  await expect(editCheckbox).toBeChecked();
  await expect(editCheckbox).toHaveCSS('background-color', 'rgb(17, 17, 16)');
  await plain(page).getByLabel('New task').press('Escape');
  const preview = card.getByRole('list', { name: 'Checklist preview', exact: true });
  const check = preview.getByRole('checkbox', { name: 'Check white balance' });
  await expect(preview.getByRole('checkbox', { name: 'Set key light' })).toBeChecked();
  await expect(check).not.toBeChecked();
  await expect(check).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await check.click();
  await expect(check).toBeChecked();
  await expect(check).toHaveCSS('background-color', 'rgb(17, 17, 16)');
  await expect(plain(page)).toHaveCount(0);
  await expect(card.getByText('2 of 2 complete', { exact: true })).toBeVisible();
  await expect(check).toBeFocused();
  await check.press('Space');
  await expect(check).not.toBeChecked();
  await expect(card.getByText('1 of 2 complete', { exact: true })).toBeVisible();
  await check.press('Control+z');
  await expect(check).toBeChecked();
  await check.press('Control+Shift+z');
  await expect(check).not.toBeChecked();
  await check.click();
  await expect(check).toBeChecked();
  await expect(plain(page)).toHaveCount(0);

  const query = { projectId, nodeId, offset: 0, limit: 1 };
  const original = value(await invoke(page, 'checklistCompletions', query));
  assert.equal(original.total, 2);
  const next = value(await invoke(page, 'checklistCompletions', { ...query, offset: original.nextOffset, sourceRevision: original.sourceRevision }));
  assert.equal(next.nextOffset, null);
  assert.notEqual(original.rows[0].completion.revision, next.rows[0].completion.revision);
  for (const row of [...original.rows, ...next.rows]) {
    assert.match(row.completion.occurredAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  }
  await card.locator('.card-head').dblclick();
  const focused = plain(page).getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: 'Check white balance' }) });
  await focused.locator('.checklist-grip').dragTo(plain(page).getByRole('listitem').first(), { targetPosition: { x: 30, y: 7 } });
  await expect(plain(page).getByRole('checkbox').first()).toHaveAccessibleName('Check white balance');
  await focused.focus();
  await focused.press('Alt+ArrowDown');
  await expect(plain(page).getByRole('checkbox').first()).toHaveAccessibleName('Set key light');
  await focused.press('Alt+ArrowUp');
  await expect(plain(page).getByRole('checkbox').first()).toHaveAccessibleName('Check white balance');
  await expect(focused).toBeFocused();
  const stale = await invoke(page, 'checklistCompletions', { ...query, sourceRevision: original.sourceRevision });
  assert.equal(stale.error.code, 'SOURCE_CHANGED');
  beforeRestart = value(await invoke(page, 'checklistCompletions', { ...query, limit: 10 }));
  assert.deepEqual(beforeRestart.rows, [...next.rows, ...original.rows]);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw new Error('Checklist capture is empty');
    return image.toPNG().toString('base64');
  });
  await writeFile(screenshot, Buffer.from(png, 'base64'));
} finally {
  await app.close();
}

app = await launch();
try {
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await button(page, 'Shoot checklist').click();
  await button(page, 'Fit all').click();
  const restored = page.locator('.react-flow__node[data-id="' + nodeId + '"]');
  await expect(restored.getByRole('checkbox', { name: 'Set key light' })).toBeChecked();
  await expect(restored.getByRole('checkbox', { name: 'Check white balance' })).toHaveCSS('background-color', 'rgb(17, 17, 16)');
  await restored.locator('.card-head').dblclick();
  await expect(plain(page).getByRole('checkbox').first()).toHaveAccessibleName('Check white balance');
  await expect(plain(page).getByRole('checkbox', { name: 'Set key light' })).toBeChecked();
  assert.deepEqual(value(await invoke(page, 'checklistCompletions', { projectId, nodeId, offset: 0, limit: 10 })), beforeRestart);

  const targetId = randomUUID();
  const linkId = randomUUID();
  const position = { x: 350, y: 40 };
  await apply(page, { kind: 'add', node: { id: targetId, label: 'Checklist summary', position,
    content: { kind: 'note', text: 'Tasks' } } });
  await apply(page, { kind: 'connect', id: linkId, source: { nodeId, portId: 'text' }, target: { nodeId: targetId, portId: 'text' } });
  const linked = value(await invoke(page, 'linkedText', { projectId, targetId, linkId }));
  assert.equal(linked.text, '- [x] Check white balance\n- [x] Set key light');

  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  const card = page.locator('.react-flow__node[data-id="' + nodeId + '"]');
  await card.locator('.card-head').dblclick();
  await plain(page).getByLabel('New task').fill('Save this task draft');
  await plain(page).getByLabel('New task').press('Control+s');
  await expect(plain(page).getByRole('checkbox', { name: 'Save this task draft' })).toBeVisible();
  await plain(page).getByLabel('New task').fill('Keep this task unsaved');
  await chromeCommand(page, 'File', 'Close Project');
  await page.getByRole('dialog', { name: 'Unsaved changes' }).getByRole('button', { name: 'Close without saving' }).click();
  await expect(page.getByRole('heading', { name: 'No project' })).toBeVisible();
  await chromeCommand(page, 'File', 'Projects');
  await button(page, 'Shoot checklist').click();
  await card.locator('.card-head').dblclick();
  await expect(plain(page).getByRole('checkbox', { name: 'Save this task draft' })).toBeVisible();
  await expect(plain(page).getByRole('checkbox', { name: 'Keep this task unsaved' })).toHaveCount(0);
  await expect(plain(page).getByLabel('New task')).toHaveValue('');
} finally {
  await app.close();
}

console.log(JSON.stringify({
  outcome: 'PASS', run, screenshot, keyboardReorder: true, focusPreserved: true,
  dragReorder: true, inlineToggleAndUndo: true, completionPersisted: true, paginatedCompletionRecords: true, staleCursorRejected: true,
  checklistTextLink: true,
  coreSha256: createHash('sha256').update(await readFile(path.join(root, '.local/bin/forge-core.exe'))).digest('hex'),
}, null, 2));
