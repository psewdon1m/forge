import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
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
  const version = await app.evaluate(({ app }) => app.getVersion());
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
  const schemeLink = await connect(scheme, 'graph', target, 'files');
  await connect(signal, 'signal', target, 'trigger');
  const site = await add('Site', 1070, portal('site', { reference: null, url: 'https://example.com/' }));
  const rejectsUrl = async (nodeId, portId, recipient, input) => {
    const before = await view();
    const reply = await api('apply', {
      projectId, operationId: randomUUID(), baseRevision: before.revision,
      change: { kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: recipient, portId: input } },
    });
    assert.equal(reply.ok, false);
    assert.equal(reply.error.code, 'LINK_INCOMPATIBLE');
    assert.deepEqual((await view()).space.links, before.space.links);
  };
  await rejectsUrl(site, 'url', target, 'files');
  const junction = await add('Junction', 1160, portal('junction', 'TextContent'));
  await connect(site, 'url', junction, 'in');
  await rejectsUrl(junction, 'out', target, 'files');
  await connect(note, 'text', junction, 'in');
  const branch = await connect(junction, 'out', target, 'files');
  await rejectsUrl(site, 'url', junction, 'in');
  await apply({ kind: 'disconnect', id: branch });
  const noteLink = await connect(note, 'text', target, 'files');
  await chromeCommand(page, 'File', 'Close Project');
  await button('Open project').click();

  const documentaryCard = page.locator('.react-flow__node[data-id="' + target + '"]');
  const openDocumentary = async () => {
    await expect(button('Import files')).toBeEnabled();
    await button('Fit all').click();
    await documentaryCard.locator('.card-head').dblclick();
  };
  const gallery = page.getByRole('region', { name: 'Documentation revision files' });
  const runSignal = () => ok(api('runWorkflow', { projectId, nodeId: signal }));
  const list = () => ok(api('documentaryFiles', { projectId, targetId: target, offset: 0, limit: 40 }));
  const revisionLabel = gallery.locator('.documentary-revision');
  const defaultArchiveFolder = '.docs/archive';
  const archives = (folder = defaultArchiveFolder) => readdir(path.join(directory, folder));
  const noteThumbnail = () => gallery.locator('article[title="Notes.txt"] .documentary-text');
  await openDocumentary();
  await expect(gallery.getByText('No revision yet.')).toBeVisible();
  await assert.rejects(archives(), { code: 'ENOENT' });

  await page.evaluate(targetId => {
    window.revisionProgressEvents = [];
    window.signalEvents = [];
    window.forge.project.onWorkflow(event => {
      if (event.status) window.signalEvents.push({ nodeId: event.nodeId, ...event.status });
      if (event.nodeId === targetId && event.status?.revision) window.revisionProgressEvents.push(event.status);
    });
  }, target);
  const signalEvents = pulse => page.evaluate(pulse => window.signalEvents.filter(event => event.pulse === pulse), pulse);
  assert.equal((await runSignal()).success, 1);
  await expect(noteThumbnail()).toHaveText('First revision text');
  await expect(gallery.locator('article[title="Drawing.pdf"] img')).toBeVisible();
  const firstRevision = await list();
  assert.deepEqual(firstRevision.items.map(file => file.name), ['Notes.txt', 'Drawing.pdf']);
  await assert.rejects(archives(), { code: 'ENOENT' });
  const archiveSaver = await add('Archive Saver', 1480, portal('saver'));
  const archiveLink = await connect(target, 'archive', archiveSaver, 'files');
  const pathLink = await connect(target, 'exportPath', archiveSaver, 'exportPath');
  assert.equal((await view()).space.links.find(link => link.id === pathLink).dataType, 'ExportPath');
  const runArchiveSaver = () => ok(api('runWorkflow', { projectId, nodeId: archiveSaver }));
  const archiveFiles = () => ok(api('linkedAssets', { projectId, targetId: archiveSaver, linkId: archiveLink, offset: 0, limit: 24 }));
  assert.deepEqual((await archiveFiles()).items.map(file => file.name), [firstRevision.archiveName]);
  assert.equal((await runArchiveSaver()).success, 1);
  assert.equal((await runArchiveSaver()).success, 1);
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
  assert.deepEqual(await archives(), [firstRevision.archiveName]);
  assert.deepEqual((await archiveFiles()).items.map(file => file.name), [secondRevision.archiveName]);
  assert.equal((await runArchiveSaver()).success, 1);
  assert.deepEqual(new Set(await archives()), new Set([firstRevision.archiveName, secondRevision.archiveName]));
  await expect(revisionLabel).toContainText(secondRevision.archiveName);

  await apply({ kind: 'disconnect', id: noteLink });
  const relay = await add('Signal Junction', 1720, portal('junction', 'Signal'));
  await connect(target, 'signal', relay, 'in');
  let saverSignal = await connect(relay, 'out', archiveSaver, 'trigger');
  const failed = await runSignal();
  assert.equal(failed.failed, 1);
  assert.equal(failed.success, 0);
  assert(!(await signalEvents(failed.pulse)).some(event => event.nodeId === archiveSaver));
  assert.equal((await archives()).length, 2);
  await expect(revisionLabel).toContainText(secondRevision.archiveName);
  await expect(noteThumbnail()).toHaveText('Second revision text');
  assert.deepEqual(await list(), secondRevision);
  assert.deepEqual((await archiveFiles()).items.map(file => file.name), [secondRevision.archiveName]);
  await expect(gallery.getByText('Connect at least one resource to Assets.')).toBeVisible();

  const direct = await connect(signal, 'signal', archiveSaver, 'trigger');
  assert.deepEqual((await view()).space.links.filter(link => link.target.nodeId === archiveSaver && link.dataType === 'Signal')
    .map(link => link.id), [direct]);
  const pool = await add('Archive Pool', 1840, portal('pool', 'FileCollection'));
  const pooledSaver = await add('Pooled Saver', 1960, portal('saver', { config: { folder: 'Pooled' } }));
  await connect(target, 'archive', pool, 'assets');
  await connect(pool, 'out', pooledSaver, 'files');
  const pooledTrigger = await connect(signal, 'signal', pooledSaver, 'trigger');
  const standalone = await add('Independent Saver', 2080, portal('saver', { config: { folder: 'Independent' } }));
  await mkdir(path.join(directory, 'Independent input'));
  await writeFile(path.join(directory, 'Independent input', 'Input.txt'), 'Independent branch');
  const independentInput = await add('Independent input', 2200, portal('directory', { folder: ['Independent input'] }));
  await connect(independentInput, 'files', standalone, 'files');
  const independentTrigger = await connect(signal, 'signal', standalone, 'trigger');
  const branched = await runSignal();
  assert.deepEqual([branched.success, branched.failed], [1, 1]);
  const branchedEvents = await signalEvents(branched.pulse);
  assert(!branchedEvents.some(event => [archiveSaver, pooledSaver].includes(event.nodeId)));
  assert(branchedEvents.some(event => event.nodeId === standalone && event.state === 'done'));
  const history = path.join(directory, '.history');
  const recordsFor = async pulse => {
    const names = await readdir(history);
    const records = await Promise.all(names.map(async name => ({ name, text: await readFile(path.join(history, name), 'utf8') })));
    return records.filter(record => record.text.includes('[' + pulse + ']'));
  };
  const failureRecords = await recordsFor(branched.pulse);
  assert.equal(failureRecords.length, 2);
  assert(failureRecords.every(record => record.text.includes('Activated by: User')));
  assert(failureRecords.some(record => record.name.includes('_documentary_') &&
    record.text.includes('Manual · Signal — Documentation — Failed')));
  assert(failureRecords.some(record => record.name.includes('_saver_') &&
    record.text.includes('Manual · Signal — Independent Saver — Success')));
  assert.equal(await readFile(path.join(directory, 'Independent', 'Input.txt'), 'utf8'), 'Independent branch');
  await assert.rejects(archives('Pooled'), { code: 'ENOENT' });
  saverSignal = await connect(relay, 'out', archiveSaver, 'trigger');
  assert.deepEqual((await view()).space.links.filter(link => link.target.nodeId === archiveSaver && link.dataType === 'Signal')
    .map(link => link.id), [saverSignal]);
  for (const id of [pooledTrigger, independentTrigger]) await apply({ kind: 'disconnect', id });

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
  const runSaver = () => ok(api('runWorkflow', { projectId, nodeId: saver }));
  assert.equal((await runSaver()).success, 1);
  const savedNotes = folder => readFile(path.join(directory, folder, 'Saved_Notes_v1.txt'), 'utf8');
  assert.equal(await savedNotes('Fallback'), 'Second revision text');
  assert.deepEqual(await readdir(path.join(directory, 'Fallback')), ['Saved_Notes_v1.txt']);
  assert.deepEqual(new Set(await archives()), new Set([firstRevision.archiveName, secondRevision.archiveName]));

  const invalidPath = await api('apply', { projectId, operationId: randomUUID(), baseRevision: (await view()).revision,
    change: { kind: 'editWorkflow', id: target, config: { folder: '../Outside' } } });
  assert.equal(invalidPath.ok, false);
  assert.equal(invalidPath.error.code, 'INVALID_INPUT');

  const customPath = 'Delivery/Revisions';
  const currentFolder = async () => JSON.parse((await view()).space.nodes.find(node => node.id === target).content.payload).config?.folder;
  await exportPath.fill(customPath);
  await exportPath.press('Tab');
  await expect.poll(currentFolder).toBe(customPath);
  assert.deepEqual(await list(), secondRevision);

  const nextNoteLink = await connect(note, 'text', target, 'files');
  const succeeded = await runSignal();
  assert.equal(succeeded.success, 2);
  const successEvents = await signalEvents(succeeded.pulse);
  const documentaryDone = successEvents.findIndex(event => event.nodeId === target && event.state === 'done');
  const saverStarted = successEvents.findIndex(event => event.nodeId === archiveSaver && event.state === 'running');
  assert(documentaryDone >= 0 && saverStarted > documentaryDone);
  const successRecords = await recordsFor(succeeded.pulse);
  assert.equal(successRecords.length, 2);
  assert(successRecords.some(record => record.name.includes('_documentary_') &&
    record.text.includes('Manual · Signal — Documentation — Success')));
  assert(successRecords.some(record => record.name.includes('_saver_') &&
    record.text.includes('Manual · Signal — Archive Saver — Success')));
  assert(successRecords.every(record => record.text.split('\n').length === 2 && record.text.endsWith(' — Forge ' + version + ' — Activated by: User\n')));
  const customRevision = await list();
  assert.deepEqual(await archives(customPath), [customRevision.archiveName]);
  assert.equal((await archives()).length, 2);
  await expect(revisionLabel).toContainText(customRevision.archiveName);
  await expect(exportPath).toHaveValue(customPath);

  const savedHistory = path.join(directory, 'History fixture backup');
  await rename(history, savedHistory);
  try {
    await writeFile(history, 'This file blocks the workflow history directory', { flag: 'wx' });
    const failedHistory = await runSignal();
    assert.deepEqual([failedHistory.success, failedHistory.failed], [0, 1]);
    const historyEvents = await signalEvents(failedHistory.pulse);
    assert(historyEvents.some(event => event.nodeId === target && event.state === 'error'));
    assert(!historyEvents.some(event => event.nodeId === archiveSaver));
    assert.deepEqual(await archives(customPath), [customRevision.archiveName]);
  } finally {
    await unlink(history);
    await rename(savedHistory, history);
  }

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
  await expect(documentaryCard.getByText('Archive', { exact: true })).toBeVisible();
  await expect(documentaryCard.getByText('Batch', { exact: true })).toBeVisible();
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
