import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'documentary-'));
const title = 'Documentary qualification';
const directory = path.join(run, title);
const app = await _electron.launch({ executablePath, args: [root], timeout: 25_000, env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'profile'),
} });

try {
  await app.evaluate(({ dialog }, locations) => {
    dialog.showOpenDialog = async (_owner, options) => ({
      canceled: false, filePaths: [options.title === 'Choose where to create the project folder' ? locations.parent : locations.project],
    });
  }, { parent: run, project: directory });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12_000);
  const button = (name, within = page) => within.getByRole('button', { name, exact: true });
  const api = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const ok = async request => {
    const reply = await request;
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => ok(api('view'));
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(title);
  await button('Create project').click();
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();

  const { projectId } = (await view()).space;
  const apply = async change => ok(api('apply', {
    projectId, operationId: randomUUID(), baseRevision: (await view()).revision, change,
  }));
  const add = async (label, x, content) => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label, position: { x, y: 64 }, content } });
    return id;
  };
  const portal = (type, payload = {}) => ({
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  });
  const connect = async (nodeId, portId, target, input) => {
    const id = randomUUID();
    await apply({ kind: 'connect', id, source: { nodeId, portId }, target: { nodeId: target, portId: input } });
    return id;
  };
  const note = await add('Notes', 32, { kind: 'note', text: 'First revision text' });
  const target = await add('Documentary', 300, portal('documents'));
  const signal = await add('Signal', 568, portal('signal-button'));
  const scheme = await add('Drawing', 836, portal('scheme', {
    elements: [{ id: randomUUID(), kind: 'note', position: { x: 0, y: 0 }, width: 320, height: 96, text: 'Saved drawing' }],
    lines: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  }));
  const noteLink = await connect(note, 'text', target, 'files');
  const schemeLink = await connect(scheme, 'graph', target, 'files');
  await connect(signal, 'signal', target, 'trigger');
  await chromeCommand(page, 'File', 'Close Project');
  await button('Open project').click();

  const documentaryCard = page.locator('.react-flow__node[data-id="' + target + '"]');
  const openDocumentary = async () => {
    await expect(button('Import files')).toBeEnabled();
    await button('Fit all').click();
    await documentaryCard.locator('.card-head').dblclick();
  };
  const gallery = page.getByRole('region', { name: 'Documentary revision files' });
  const runSignal = () => ok(api('runWorkflow', { projectId, nodeId: signal }));
  const list = () => ok(api('documentaryFiles', { projectId, targetId: target, offset: 0, limit: 40 }));
  const revisionLabel = gallery.locator('.documentary-revision');
  const defaultArchiveFolder = '.docs/archive';
  const archives = (folder = defaultArchiveFolder) => readdir(path.join(directory, folder));
  const noteThumbnail = () => gallery.locator('article[title="Notes.txt"] .documentary-text');
  await openDocumentary();
  await expect(gallery.getByText('No saved revision yet.')).toBeVisible();
  await assert.rejects(archives(), { code: 'ENOENT' });

  await page.evaluate(targetId => {
    window.revisionProgressEvents = [];
    window.forge.project.onWorkflow(event => {
      if (event.nodeId === targetId && event.status?.revision) window.revisionProgressEvents.push(event.status);
    });
  }, target);
  assert.equal((await runSignal()).success, 1);
  await expect(noteThumbnail()).toHaveText('First revision text');
  await expect(gallery.locator('article[title="Drawing.pdf"] img')).toBeVisible();
  const firstRevision = await list();
  assert.deepEqual(firstRevision.items.map(file => file.name), ['Notes.txt', 'Drawing.pdf']);
  assert.deepEqual(await archives(), [firstRevision.archiveName]);
  const zip = await readFile(path.join(directory, defaultArchiveFolder, firstRevision.archiveName));
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  for (const file of firstRevision.items) assert(zip.includes(Buffer.from(file.name)));
  await expect(revisionLabel).toContainText(firstRevision.archiveName);
  await expect(gallery.getByRole('progressbar', { name: 'Revision progress' })).toHaveAttribute('value', '100');
  await expect(gallery.getByText(/^Elapsed \d/)).toBeVisible();
  const progress = await page.evaluate(() => window.revisionProgressEvents);
  assert.deepEqual([...new Set(progress.map(event => event.revision.phase))], ['preparing', 'archiving', 'saving']);
  assert(progress.some(event => event.state === 'running' && event.revision.remainingMs > 0));
  assert.equal(progress.at(-1).state, 'done');
  assert(progress.at(-1).revision.finishedAt >= progress[0].revision.startedAt);

  await apply({ kind: 'editNote', id: note, text: 'Second revision text' });
  await apply({ kind: 'disconnect', id: schemeLink });
  await button('Back').click();
  await openDocumentary();
  await expect(noteThumbnail()).toHaveText('First revision text');
  await expect(button('Drawing.pdf', gallery)).toBeVisible();
  assert.deepEqual(await list(), firstRevision);
  await expect(revisionLabel).toContainText(firstRevision.archiveName);

  assert.equal((await runSignal()).success, 1);
  await expect(noteThumbnail()).toHaveText('Second revision text');
  await expect(button('Drawing.pdf', gallery)).toHaveCount(0);
  const secondRevision = await list();
  assert.notEqual(secondRevision.sourceRevision, firstRevision.sourceRevision);
  assert.deepEqual(secondRevision.items.map(file => file.name), ['Notes.txt']);
  assert.notEqual(secondRevision.archiveName, firstRevision.archiveName);
  assert.deepEqual(new Set(await archives()), new Set([firstRevision.archiveName, secondRevision.archiveName]));
  await expect(revisionLabel).toContainText(secondRevision.archiveName);

  await apply({ kind: 'disconnect', id: noteLink });
  const failed = await runSignal();
  assert.equal(failed.failed, 1);
  assert.equal(failed.success, 0);
  assert.equal((await archives()).length, 2);
  await expect(revisionLabel).toContainText(secondRevision.archiveName);
  await expect(noteThumbnail()).toHaveText('Second revision text');
  assert.deepEqual(await list(), secondRevision);
  await expect(gallery.getByText('Connect at least one resource to Assets.')).toBeVisible();

  await button('Back').click();
  await chromeCommand(page, 'File', 'Close Project');
  await button('Open project').click();
  await openDocumentary();
  await expect(noteThumbnail()).toHaveText('Second revision text');
  await expect(revisionLabel).toContainText(secondRevision.archiveName);
  const exportPath = gallery.getByRole('textbox', { name: 'Export path', exact: true });
  await expect(exportPath).toHaveValue(defaultArchiveFolder);
  const saver = await add('Saver', 1290, portal('saver', { config: { folder: 'Fallback', prefix: 'Saved', suffix: 'v1' } }));
  await connect(target, 'files', saver, 'files');
  const pathLink = await connect(target, 'exportPath', saver, 'exportPath');
  assert.equal((await view()).space.links.find(link => link.id === pathLink).dataType, 'ExportPath');
  const runSaver = () => ok(api('runWorkflow', { projectId, nodeId: saver }));
  assert.equal((await runSaver()).success, 1);
  const savedNotes = folder => readFile(path.join(directory, folder, 'Saved_Notes_v1.txt'), 'utf8');
  assert.equal((await runSaver()).success, 1);
  assert.deepEqual(new Set(await archives()), new Set([firstRevision.archiveName, secondRevision.archiveName]));

  const invalidPath = await api('apply', { projectId, operationId: randomUUID(), baseRevision: (await view()).revision,
    change: { kind: 'editWorkflow', id: target, config: { folder: '../Outside' } } });
  assert.equal(invalidPath.ok, false);
  assert.equal(invalidPath.error.code, 'INVALID_INPUT');

  const customPath = 'Delivery/Revisions';
  const currentFolder = async () => JSON.parse((await view()).space.nodes.find(node => node.id === target).content.payload).config?.folder;
  await exportPath.fill(customPath);
  await button('Save workflow settings', gallery).click();
  await expect.poll(currentFolder).toBe(customPath);
  assert.deepEqual(await list(), secondRevision);

  const nextNoteLink = await connect(note, 'text', target, 'files');
  const saverSignal = await connect(target, 'signal', saver, 'trigger');
  assert.equal((await runSignal()).success, 2);
  const customRevision = await list();
  assert.deepEqual(await archives(customPath), [customRevision.archiveName]);
  assert.equal((await archives()).length, 2);
  await expect(revisionLabel).toContainText(customRevision.archiveName);
  await expect(exportPath).toHaveValue(customPath);

  await apply({ kind: 'disconnect', id: pathLink });
  assert.equal((await runSaver()).success, 1);
  assert.equal(await savedNotes('Fallback'), 'Second revision text');
  await apply({ kind: 'disconnect', id: saverSignal });
  await apply({ kind: 'disconnect', id: nextNoteLink });

  const sourceFolder = path.join(directory, 'Many files');
  await mkdir(sourceFolder);
  const names = Array.from({ length: 103 }, (_, index) => 'File-' + String(index + 1).padStart(3, '0') + '.txt');
  await Promise.all(names.map(name => writeFile(path.join(sourceFolder, name), 'Contents of ' + name)));
  const source = await add('Directory', 1030, portal('directory', { folder: ['Many files'] }));
  await connect(source, 'files', target, 'files');
  assert.equal((await runSignal()).success, 1);

  const files = gallery.locator('.documentary-caption > button');
  await expect(files).toHaveText(names);
  await expect(button('Previous files', gallery)).toHaveCount(0);
  await expect(button('Next files', gallery)).toHaveCount(0);
  const pane = page.locator('.plain-content').filter({ has: gallery });
  await expect(pane).toHaveCSS('scrollbar-width', 'none');
  const bounds = await pane.boundingBox();
  assert.ok(bounds);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 30_000);
  await expect.poll(() => pane.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(files.last()).toBeInViewport();
  await expect(gallery.locator('.documentary-file').last().locator('.documentary-text'))
    .toHaveText('Contents of ' + names.at(-1));

  await button('Back').click();
  await expect(documentaryCard.getByRole('progressbar', { name: 'Revision progress' })).toHaveAttribute('value', '100');
  await button('Fit all').click();
  const prefix = page.locator('.react-flow__node[data-id="' + saver + '"]').getByRole('textbox', { name: 'Prefix', exact: true });
  await prefix.click();
  await expect(prefix).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Render');
  await expect(prefix).toHaveValue('Render');
  await prefix.press('Enter');
  await expect.poll(async () => JSON.parse((await view()).space.nodes.find(node => node.id === saver).content.payload).config.prefix)
    .toBe('Render');
  console.log('Documentary revision progress, ZIP-only archive destinations, gallery and Saver PASS. Evidence: ' + run);
} finally { await app.close(); }
