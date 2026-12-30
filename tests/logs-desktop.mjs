import { chromeCommand, operationNotice } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';

const runCommand = promisify(execFile);
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'logs-ui-'));
const profile = path.join(run, 'Profile');
const syntheticPath = 'Synthetic_private_path';
const projectParent = path.join(run, syntheticPath);
const syntheticTitle = 'Synthetic project private title';
const syntheticText = '{"headers":{"Authorization":"Bearer synthetic-fake-token"},"source":"https://example.invalid/?api_key=extract-me"}';
const project = path.join(projectParent, syntheticTitle);
const exportPath = path.join(run, 'diagnostics.zip');
await mkdir(projectParent);

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile },
  });
  await app.firstWindow();
  await app.evaluate(({ dialog, BrowserWindow }, paths) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (paths.capture) window.setContentSize(1400, 860);
    window.show();
    window.webContents.setBackgroundThrottling(false);
    globalThis.cancelDiagnosticDownload = true;
    globalThis.confirmDiagnosticsClear = false;
    dialog.showMessageBox = async () => ({ response: globalThis.confirmDiagnosticsClear ? 1 : 0 });
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: [
        options.title === 'Choose where to create the project folder' ||
        options.title === 'Choose the default project folder' ? paths.projectParent : paths.project,
      ],
    });
    dialog.showSaveDialog = async (_owner, options) => {
      if (!options.defaultPath?.startsWith('forge-logs-')) throw new Error('Expected a diagnostics archive picker');
      return { canceled: globalThis.cancelDiagnosticDownload, filePath: paths.exportPath };
    };
  }, { project, projectParent, exportPath, capture: process.env.FORGE_LOGS_CAPTURE === '1' });
  return app;
}

function value(reply) {
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}

let app = await launch();
let projectId;
let correlationId;
let eventId;
try {
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(syntheticTitle);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: syntheticTitle })).toBeVisible();
  projectId = value(await page.evaluate(() => window.forge.project.view())).space.projectId;
  const edit = {
    projectId, operationId: randomUUID(), baseRevision: 9,
    change: { kind: 'add', node: { id: randomUUID(), label: 'Private note', position: { x: 0, y: 0 },
      content: { kind: 'note', text: syntheticText } } },
  };
  const rejected = await page.evaluate(input => window.forge.project.apply(input), edit);
  assert.equal(rejected.error.code, 'REVISION_CONFLICT');
  correlationId = rejected.error.correlationId;
  assert.match(correlationId, /^[0-9a-f-]{36}$/);
  const localError = value(await page.evaluate(() => window.forge.project.logsPage({ before: null, query: 'REVISION_CONFLICT' }))).rows[0];
  assert.equal(localError.targetId, projectId);
  eventId = localError.id;
  const added = value(await page.evaluate(input => window.forge.project.apply(input), { ...edit, baseRevision: 0 }));
  const groupId = randomUUID();
  const grouped = value(await page.evaluate(input => window.forge.project.apply(input), {
    projectId, operationId: randomUUID(), baseRevision: added.revision,
    change: { kind: 'groupSelection', id: groupId, ids: [edit.change.node.id],
      frame: { position: { x: -8, y: -8 }, size: { width: 420, height: 240 } } },
  }));
  const moved = value(await page.evaluate(input => window.forge.project.apply(input), {
    projectId, operationId: randomUUID(), baseRevision: grouped.revision,
    change: { kind: 'moveSelection', placements: [{ id: edit.change.node.id, position: { x: 600, y: 0 } }],
      groupMembership: [{ id: groupId, members: [] }] },
  }));
  await page.evaluate(({ projectId, nodeId }) => window.forge.project.reportMonitorBackend({
    projectId, nodeId, pipeline: true, kind: 'zebra', backend: 'webgpu-statistics-failed',
  }), { projectId, nodeId: edit.change.node.id });
  await chromeCommand(page, 'File', 'Logs');
  await expect(page.getByRole('heading', { name: 'Logs', exact: true })).toBeVisible();
  const conflict = page.getByRole('button', { name: 'Add object REVISION_CONFLICT' });
  await expect(conflict).toBeVisible();
  await conflict.click();
  const details = page.getByLabel('Event details', { exact: true });
  await expect(details).toContainText(correlationId);
  await expect(details).toContainText('The project changed after the operation was prepared.');
  await expect(details).toContainText('Local time');
  await expect(details).toContainText('App version');
  await expect(details).toContainText('Duration');
  if (process.env.FORGE_LOGS_CAPTURE === '1') await page.screenshot({ path: path.join(run, 'logs-details.png'), timeout: 5000 });
  await page.getByRole('button', { name: 'Close event details' }).click();
  await expect(page.getByText('Project history', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Logs guide', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Read and manage Logs', exact: true })).toBeVisible();
  await expect(page.getByText('Send Signal Timer pulse', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open Logs', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Logs', exact: true })).toBeVisible();
  await chromeCommand(page, 'File', 'Settings');
  const settingsSearch = page.getByRole('searchbox', { name: 'Search settings' });
  await settingsSearch.fill('Wavelength Monitor');
  await settingsSearch.press('Enter');
  await expect(page.getByRole('heading', { name: 'Performance', exact: true })).toBeVisible();
  const imageScopeLogs = page.getByRole('button', { name: 'View image scope logs', exact: true });
  await page.getByRole('heading', { name: 'Performance', exact: true }).hover();
  await imageScopeLogs.hover();
  await expect(page.getByRole('tooltip')).toContainText('failed sample reads');
  await imageScopeLogs.click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:image scopes');
  await expect(page.getByRole('button', { name: 'Image scopes', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Web', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:web');
  await chromeCommand(page, 'File', 'Settings');
  await settingsSearch.fill('Translation Trainer');
  await expect(page.getByRole('status').filter({ hasText: 'No settings match' })).toBeVisible();
  await settingsSearch.fill('Typing Trainer');
  await settingsSearch.press('Enter');
  await expect(page.getByRole('heading', { name: 'Practice nodes', exact: true })).toBeVisible();
  const practiceLogs = page.getByRole('button', { name: 'View practice logs', exact: true });
  await page.getByRole('heading', { name: 'Workspace', exact: true }).hover();
  await practiceLogs.hover();
  await expect(page.getByRole('tooltip')).toContainText('creation and save events');
  await practiceLogs.click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:practice');
  await expect(page.getByRole('button', { name: 'Practice', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await chromeCommand(page, 'File', 'Settings');
  await settingsSearch.fill('Copy image');
  await settingsSearch.press('Enter');
  await page.getByRole('button', { name: 'View Copy image logs', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('Copy image to clipboard');
  await chromeCommand(page, 'File', 'Settings');
  await settingsSearch.fill('Include private details in Data');
  await settingsSearch.press('Enter');
  await expect(page.getByText(/In Metadata Inspection, open Data/)).toBeVisible();
  await settingsSearch.fill('View Indicator logs');
  await settingsSearch.press('Enter');
  await page.getByRole('button', { name: 'View Indicator logs', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:indicator');
  await chromeCommand(page, 'File', 'Settings');
  await settingsSearch.fill('group membership');
  await settingsSearch.press('Enter');
  await page.getByRole('button', { name: 'View Canvas logs', exact: true }).click();
  const eventSearch = page.getByRole('searchbox', { name: 'Search events' });
  await expect(eventSearch).toHaveValue('component:canvas');
  await eventSearch.fill('group membership');
  await page.getByRole('button', { name: 'Move selection', exact: true }).click();
  await expect(details).toContainText('Group memberships updated');
  await expect(details.getByText('1', { exact: true })).toBeVisible();
  await chromeCommand(page, 'File', 'Settings');
  await settingsSearch.fill('View Pipeline logs');
  await settingsSearch.press('Enter');
  await page.getByRole('button', { name: 'View Pipeline logs', exact: true }).click();
  await expect(eventSearch).toHaveValue('component:pipeline');
  await eventSearch.fill('Zebra Monitor');
  await page.getByRole('button', { name: /Exposure statistics · Switched to CPU/ }).click();
  await expect(details.getByText('Zebra Monitor', { exact: true })).toBeVisible();
  await chromeCommand(page, 'File', 'Settings');
  await page.getByRole('button', { name: 'Performance', exact: true }).click();
  await page.getByRole('button', { name: 'View render logs', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('Render Editor video');
  const editorFilter = page.getByRole('button', { name: 'Editor', exact: true });
  await editorFilter.click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:editor');
  await expect(editorFilter).toHaveAttribute('aria-pressed', 'true');
  await chromeCommand(page, 'File', 'Settings');
  await page.getByRole('button', { name: 'File analysis', exact: true }).click();
  const runtime = page.getByRole('region', { name: 'Metadata runtime', exact: true });
  await expect(runtime.getByRole('status')).toHaveText('This development build uses locally configured tools and models.');
  await page.getByRole('button', { name: 'Section guide', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'File analysis and the Metadata runtime', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open this section in Settings', exact: true }).click();
  const metadataLogs = runtime.getByRole('button', { name: 'View Metadata logs' });
  await expect(runtime.getByRole('status')).toHaveText('This development build uses locally configured tools and models.');
  await expect(async () => {
    await runtime.getByRole('heading', { name: 'Metadata runtime' }).hover();
    await metadataLogs.hover();
    await expect(page.getByRole('tooltip')).toContainText('Show Metadata Inspection, Cleaner and runtime events in Logs.', { timeout: 1800 });
  }).toPass({ timeout: 7500 });
  await page.getByRole('button', { name: 'View privacy logs', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:privacy');
  await chromeCommand(page, 'File', 'Settings');
  await page.getByRole('button', { name: 'File analysis', exact: true }).click();
  await metadataLogs.click();
  const search = page.getByRole('searchbox', { name: 'Search events' });
  await expect(search).toHaveValue('component:metadata');
  await expect(conflict).toHaveCount(0);
  await page.getByRole('button', { name: 'Metadata', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(conflict).toBeVisible();
  await chromeCommand(page, 'File', 'Settings');
  await settingsSearch.fill('View component logs');
  await settingsSearch.press('Enter');
  await expect(page.getByRole('heading', { name: 'Components', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View component logs', exact: true }).click();
  await expect(search).toHaveValue('component:components');
  await page.getByRole('button', { name: 'Research', exact: true }).click();
  await expect(search).toHaveValue('component:research');
  await chromeCommand(page, 'File', 'Settings');
  await page.getByRole('button', { name: 'Updates', exact: true }).click();
  await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open release downloads', exact: true })).toBeVisible();
  await expect(page.getByText('Logs reference')).toBeVisible();
  await page.getByRole('button', { name: 'View update logs', exact: true }).click();
  await expect(search).toHaveValue('component:updates');
  const updateEvent = page.getByRole('button', { name: 'Check Stable release metadata UPDATER_UNAVAILABLE' });
  await expect(updateEvent).toBeVisible();
  await updateEvent.click();
  await expect(page.getByLabel('Event details', { exact: true })).toContainText('UPDATER_UNAVAILABLE');
  await page.getByRole('button', { name: 'Close event details' }).click();
  await chromeCommand(page, 'File', 'Settings');
  await settingsSearch.fill('Saver export path');
  await settingsSearch.press('Enter');
  await expect(page.getByRole('heading', { name: 'Storage & backups', exact: true })).toBeVisible();
  await expect(page.getByText('Set file export folders on each Saver card.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Storage & backups', exact: true }).click();
  await page.getByRole('button', { name: 'Section guide', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Storage & backups preferences', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open this section in Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Storage & backups', exact: true })).toBeVisible();
  const folder = page.getByRole('region', { name: 'Default project folder' });
  await folder.getByRole('button', { name: /^Choose/ }).click();
  await expect(folder.locator('output')).toHaveText(projectParent);
  await folder.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(folder.locator('output')).toHaveText('Documents');
  await chromeCommand(page, 'File', 'Logs');
  await expect(page.getByRole('button', { name: 'Set default project folder', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reset default project folder', exact: true })).toBeVisible();
  const location = value(await page.evaluate(() => window.forge.project.logsPage({
    before: null, query: 'default project folder',
  })));
  assert.equal(location.rows.length, 2);
  assert(location.rows.every(row => row.targetId === null));
  assert(!JSON.stringify(location.rows).includes(syntheticPath));
  assert.equal(value(await page.evaluate(() => window.forge.project.exportLogs())), null);
  assert(!(await readdir(run)).includes('diagnostics.zip'));
  await app.evaluate(() => { globalThis.cancelDiagnosticDownload = false; });
  await page.getByRole('button', { name: 'Export ZIP' }).click();
  await expect(operationNotice(page, 'Export logs', 'success')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Export diagnostics archive', exact: true }).first()).toBeVisible();
  const savedBytes = await readFile(exportPath);
  const duplicate = await page.evaluate(() => window.forge.project.exportLogs());
  assert.equal(duplicate.error.code, 'EXPORT_EXISTS');
  assert.deepEqual(await readFile(exportPath), savedBytes);
  const lock = new DatabaseSync(path.join(profile, 'diagnostics', 'audit.sqlite'));
  try {
    lock.exec('BEGIN IMMEDIATE');
    const saved = await page.evaluate(({ id, revision }) => window.forge.project.apply({
      projectId: id, operationId: crypto.randomUUID(), baseRevision: revision,
      change: { kind: 'renameProject', title: 'Committed while diagnostics were locked' },
    }), { id: projectId, revision: moved.revision });
    assert.equal(value(saved).revision, moved.revision + 1);
    await expect(operationNotice(page, 'Diagnostics', 'warning')).toBeVisible();
  } finally {
    lock.close();
  }
} finally {
  await app.close();
}

const archive = await readFile(exportPath);
const archiveSha256 = createHash('sha256').update(archive).digest('hex');
const membersOutput = await runCommand('tar.exe', ['-tf', exportPath]);
const members = membersOutput.stdout.trim().split(/\r?\n/);
assert.deepEqual(members, ['events.jsonl', 'errors.json', 'README.txt', 'raw/runtime-01.jsonl', 'manifest.json']);
const member = async name => (await runCommand('tar.exe', ['-xOf', exportPath, name])).stdout;
const manifest = JSON.parse(await member('manifest.json'));
const events = (await member('events.jsonl')).trim().split(/\r?\n/).map(JSON.parse);
const errors = JSON.parse(await member('errors.json'));
assert.equal(manifest.format, 'forge-diagnostics');
assert.equal(manifest.schemaVersion, 3);
assert.equal(manifest.identityScope, 'archive');
assert.equal(manifest.update, undefined, 'An unmanaged runtime has no verified release context');
assert.equal(manifest.auditEvents, events.length);
assert.equal(manifest.errorEvents, errors.length);
assert.equal(errors.length, 1);
assert.equal(errors[0].error.code, 'REVISION_CONFLICT');
assert.equal(errors[0].correlationId, correlationId);
assert.notEqual(errors[0].targetId, projectId);
assert.match(errors[0].targetId, /^[0-9a-f-]{36}$/);
assert.notEqual(errors[0].id, eventId);
assert.deepEqual(events.find(row => row.correlationId === correlationId), errors[0]);
assert.equal(events.find(row => row.action === 'apply' && row.outcome === 'success').targetId, errors[0].targetId);
assert.equal(errors[0].error.stackTrace, null);
assert(events.some(row => row.action === 'logs-export' && row.outcome === 'canceled'));
assert(!events.some(row => row.action === 'logs-export' && row.outcome === 'success'));
const runtime = JSON.parse((await member('raw/runtime-01.jsonl')).trim());
assert.equal(runtime.action, 'start');
for (const forbidden of [syntheticPath, syntheticTitle, 'Private note', 'synthetic-fake-token', 'extract-me', 'example.invalid', projectId, eventId]) {
  assert(!archive.includes(Buffer.from(forbidden)), 'unexpected retained value ' + forbidden);
}

const sqlitePath = path.join(profile, 'diagnostics', 'audit.sqlite');
const database = new DatabaseSync(sqlitePath);
try {
  const occurredAt = Date.now();
  const template = {
    occurredAt,
    observation: { action: 'apply', outcome: 'success', projectId, errorCode: null },
  };
  const insert = database.prepare('INSERT INTO events(occurred_at,payload) VALUES (?,?)');
  database.exec('BEGIN');
  for (let i = 0; i < 204; i++) {
    insert.run(occurredAt, JSON.stringify({
      ...template, id: randomUUID(), observation: { ...template.observation, correlationId: randomUUID() },
    }));
  }
  const expired = occurredAt - 9 * 24 * 60 * 60 * 1000;
  insert.run(expired, JSON.stringify({ ...template, occurredAt: expired, id: randomUUID(),
    observation: { ...template.observation, correlationId: randomUUID() } }));
  database.exec('COMMIT');
} finally {
  database.close();
}
app = await launch();
try {
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Logs');
  await expect(page.getByRole('row')).toHaveCount(51);
  const initial = value(await page.evaluate(() => window.forge.project.logsPage(null)));
  const older = value(await page.evaluate(cursor => window.forge.project.logsPage(cursor), initial.older));
  assert(older.rows.some(row => row.correlationId === correlationId));
  assert.equal(new Set([...initial.rows, ...older.rows].map(row => row.id)).size, initial.rows.length + older.rows.length);
  await page.getByRole('button', { name: 'Older', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Newer', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Latest events' }).click();
  await expect(page.getByRole('table', { name: 'Log events' })).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('row')).toHaveCount(51);
  const stream = page.locator('main.logs-page');
  await expect(stream).toHaveCSS('scrollbar-width', 'none');
  const scrollTop = await stream.evaluate(list => { list.scrollTop = 200; return list.scrollTop; });
  assert(scrollTop > 0);
  value(await page.evaluate(() => window.forge.project.open()));
  await expect(page.getByRole('button', { name: 'Refresh latest' })).toBeVisible();
  assert.equal(await stream.evaluate(list => list.scrollTop), scrollTop);
  await page.getByRole('button', { name: 'Refresh latest' }).click();
  await expect(page.getByRole('row').nth(1)).toContainText('Open project');
  const converter = randomUUID();
  const workflow = value(await page.evaluate(async ({ projectId, converter }) => {
    const api = window.forge.project;
    const view = await api.view();
    const added = await api.apply({ projectId, baseRevision: view.value.revision, operationId: crypto.randomUUID(),
      change: { kind: 'add', node: { id: converter, label: 'Test workflow node', position: { x: 0, y: 0 },
        content: { kind: 'portal', plainId: crypto.randomUUID(), typeId: 'forge.converter', schemaVersion: 1, payload: '{}' } } }
    });
    return added.ok ? api.runWorkflow({ projectId, nodeId: converter }) : added;
  }, { projectId, converter }));
  assert.equal(workflow.failed, 1);
  const steps = value(await page.evaluate(query => window.forge.project.logsPage({ before: null, query }), workflow.pulse));
  const failed = steps.rows.find(row => row.action === 'workflow-step');
  assert.equal(failed?.severity, 'error');
  assert.equal(failed?.details?.nodeId, converter);
  assert.equal(failed?.details?.trigger, 'manual');
  assert.equal(failed?.error?.code, 'WORKFLOW_INPUT_MISSING');
  assert(steps.rows.some(row => row.action === 'workflow-run' && row.severity === 'warning'));
  await page.getByRole('button', { name: 'Error', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search events' }).fill(correlationId);
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(page.getByRole('row').nth(1)).toContainText('REVISION_CONFLICT');
  await page.getByRole('searchbox', { name: 'Search events' }).fill('');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'Log storage', exact: true }).click();
  const storage = page.getByRole('dialog', { name: 'Log storage' });
  await storage.getByLabel('Keep logs').selectOption('7');
  await storage.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(storage.getByRole('status')).toContainText('1 event removed');
  await storage.getByRole('button', { name: 'Clean now', exact: true }).click();
  await expect(storage.getByRole('status')).toContainText('0 events removed');
  await storage.getByRole('button', { name: 'Clear logs…', exact: true }).click();
  await expect(storage.getByRole('status')).toHaveText('Cleanup canceled.');
  await app.evaluate(() => { globalThis.confirmDiagnosticsClear = true; });
  await storage.getByRole('button', { name: 'Clear logs…', exact: true }).click();
  await expect(storage.getByRole('status')).toContainText('reclaimed');
  await storage.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByText('No retained events.', { exact: true })).toBeVisible();
  const afterClear = value(await page.evaluate(() => window.forge.project.logsPage(null)));
  assert.equal(afterClear.storage.eventCount, 0);
  assert.equal(afterClear.storage.retentionDays, 7);
} finally {
  await app.close();
}

console.log(JSON.stringify({
  outcome: 'PASS', run, archiveSha256, zipMembers: members, retainedErrorCorrelated: true,
  firstExportExcludedItsOwnOutcome: true, forbiddenInputExcluded: true, reopenedAudit: true,
  pagingWithoutDuplicate: true, firstPageSize: 50, existingArchivePreserved: true, liveScrollAnchorPreserved: true,
  auditWriteFailureVisible: true, projectWriteSurvived: true, workflowStepCorrelated: true,
  retentionApplied: true, cleanupConfirmed: true, scrollbarHidden: true,
}, null, 2));
