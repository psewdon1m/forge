import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName, PDFOperator, PDFRawStream, PDFString, rgb } from 'pdf-lib';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const qualification = installation ? tmpdir() : path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'metadata-cleaner-desktop-'));
const title = 'Cleaner qualification';
const project = path.join(run, title);
const privateTitle = 'PRIVATE CLEANER DESKTOP FIXTURE';
const app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
  env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });

try {
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(window => { window.show(); window.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  await app.evaluate(({ dialog }, parent) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [parent] });
  }, run);
  const button = (owner, name) => owner.getByRole('button', { name, exact: true });
  const article = name => page.getByRole('article', { name, exact: true });
  const value = async (name, args) => {
    const reply = await page.evaluate(([name, args]) => window.forge.project[name](args), [name, args]);
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  const apply = async change => {
    const view = await value('view');
    await value('apply', { projectId: view.space.projectId, baseRevision: view.revision, operationId: randomUUID(), change });
  };
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(title);
  await button(page, 'Create project').click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await chromeCommand(page, 'New node', 'Metadata Inspection');
  await expect(article('Metadata Inspection')).toBeVisible();
  await chromeCommand(page, 'New node', 'Metadata Cleaner');
  await expect(article('Metadata Cleaner')).toBeVisible();
  const graph = await value('view');
  const id = graph.space.nodes.find(node => node.content.typeId === 'forge.metadata-cleaner').id;
  assert.equal(JSON.parse(graph.space.nodes.find(node => node.id === id).content.payload).config.mode, 'safe');
  // Exercise the compatibility path as stored by projects created before v2.
  await apply({ kind: 'editWorkflow', id, config: { mode: 'full' } });
  const inspector = graph.space.nodes.find(node => node.content.typeId === 'forge.metadata').id;
  const report = randomUUID(), directory = randomUUID(), trigger = randomUUID(), sink = randomUUID();
  for (const [nodeId, type, label, x, y, payload] of [
    [directory, 'directory', 'Inputs', -430, 20, { folder: ['inputs'] }],
    [trigger, 'signal-button', 'Signal Button', -430, 280, {}],
    [report, 'dataset', 'Cleaner report', 470, 20, {}],
    [sink, 'saver', 'Saver', 470, 290, { config: { folder: 'exported' } }],
  ]) {
    await apply({ kind: 'add', node: { id: nodeId, label, position: { x, y }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
    } } });
  }
  for (const [source, output, target, input] of [
    [directory, 'files', id, 'files'], [trigger, 'signal', id, 'trigger'], [id, 'signal', sink, 'trigger'],
    [id, 'files', sink, 'files'], [id, 'data', report, 'data'], [id, 'files', inspector, 'files'],
  ]) {
    await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: source, portId: output },
      target: { nodeId: target, portId: input } });
  }
  const input = path.join(project, 'inputs');
  await mkdir(input);
  const media = path.join(input, 'clip-0.MP4');
  const ffmpeg = slot ? path.join(slot, 'resources', 'bin', 'metadata-tools', 'ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
  execFileSync(nativeToolPath(ffmpeg), ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:r=12:d=1',
    '-threads', '1', '-metadata', 'title=' + privateTitle, '-c:v', 'libx264', media], { windowsHide: true, timeout: 25_000 });
  for (let i = 1; i < 6; i++) await copyFile(media, path.join(input, 'clip-' + i + '.MP4'));
  const layered = await PDFDocument.create();
  const paper = layered.addPage([420, 240]);
  const image = await layered.embedPng(await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png')));
  paper.drawImage(image, { x: 0, y: 0, width: 420, height: 240 });
  paper.drawRectangle({ x: 20, y: 30, width: 65, height: 45, color: rgb(1, 1, 1) });
  const hidden = layered.context.register(layered.context.obj({ Type: 'OCG', Name: PDFString.of('Hidden') }));
  layered.catalog.set(PDFName.of('OCProperties'), layered.context.obj({ OCGs: [hidden], D: { OFF: [hidden] } }));
  paper.node.Resources().set(PDFName.of('Properties'), layered.context.obj({ Hidden: hidden }));
  paper.pushOperators(PDFOperator.of('BDC', [PDFName.of('OC'), PDFName.of('Hidden')]));
  paper.drawText(privateTitle, { x: 20, y: 100, size: 10 });
  paper.pushOperators(PDFOperator.of('EMC'));
  await layered.attach(new TextEncoder().encode(privateTitle), 'hidden.txt');
  await writeFile(path.join(input, 'layered.pdf'), await layered.save());
  const managedUsd = process.env.FORGE_MANAGED_OPENUSD_PYTHON;
  if (slot) assert.ok(managedUsd, 'The installed qualification must provide the optional OpenUSD component');
  const python = managedUsd && path.toNamespacedPath(managedUsd);
  const scene = path.join(input, 'scene.USDC');
  const fileCount = python ? 8 : 7;
  if (python) {
    const ascii = path.join(run, 'scene.usda');
    await writeFile(ascii, '#usda 1.0\n(\n    "' + privateTitle + '"\n)\ndef Xform "GeometryAnchor" {}\n');
    execFileSync(python, ['-I', '-c', 'from pxr import Sdf; import sys; assert Sdf.Layer.FindOrOpen(sys.argv[1]).Export(sys.argv[2])',
      ascii, scene], { windowsHide: true, timeout: 25_000 });
  }
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button(page, 'Fit all').click();
  const cleaner = article('Metadata Cleaner');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button(page, 'Fit all').click();
  await expect(cleaner.getByText('Legacy settings · Full', { exact: true })).toBeVisible();
  await expect(cleaner.locator('.lucide-eraser')).toHaveCount(1);
  await expect(cleaner.locator('.space-port.target')).toHaveCount(2);
  await expect(cleaner.locator('.space-port.source')).toHaveCount(3);
  await expect(cleaner.getByText(fileCount + ' files', { exact: true })).toBeVisible();
  await expect(button(cleaner, 'Run Metadata Cleaner')).toHaveCount(0);
  await cleaner.press('Enter');
  await cleaner.dblclick({ position: { x: 50, y: 17 } });
  await expect(cleaner).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
  await page.evaluate(() => {
    window.cleanerTestEvents = [];
    window.forge.project.onWorkflow(event => { if (event.status) window.cleanerTestEvents.push(event); });
  });
  await button(article('Signal Button'), 'Send signal').click();
  await expect(cleaner.getByRole('progressbar', { name: 'Metadata cleaning progress' })).toBeVisible({ timeout: 5_000 });
  await expect(cleaner.getByText(/Elapsed/)).toBeVisible();
  await expect(cleaner.getByText(/Remaining|Estimating time left/)).toBeVisible();
  await page.screenshot({ path: path.join(run, 'cleaning-progress.png') });
  await expect(cleaner.getByText(fileCount + ' files cleaned', { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect.poll(async () => {
    const events = await page.evaluate(() => window.cleanerTestEvents);
    return events.some(event => event.nodeId === sink && event.status.state === 'done');
  }).toBe(true);
  const exported = await readFile(path.join(project, 'exported', 'clip-0.MP4'));
  assert(!exported.includes(privateTitle));
  assert((await readFile(media)).includes(privateTitle));
  async function assertFlattened() {
    const flattened = await PDFDocument.load(await readFile(path.join(project, 'exported', 'layered.pdf')), { updateMetadata: false });
    assert.equal(flattened.getPageCount(), 1);
    assert(!flattened.catalog.has(PDFName.of('Names')));
    assert(!flattened.catalog.has(PDFName.of('OCProperties')));
    const pageResources = flattened.getPage(0).node.Resources();
    assert.equal(pageResources.lookup(PDFName.of('XObject'), PDFDict).keys().length, 1);
    assert.equal(pageResources.lookup(PDFName.of('Font'), PDFDict).keys().length, 0);
    const imageStreams = flattened.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFRawStream &&
      object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
    assert.equal(imageStreams.length, 1);

    const selection = { projectId: graph.space.projectId, targetId: inspector };
    const operationId = randomUUID();
    let resultId;
    await expect.poll(async () => {
      const input = { ...selection, operationId, baseRevision: (await value('view')).revision };
      const reply = await page.evaluate(request => window.forge.project.runMetadata(request), input);
      if (!reply.ok) {
        assert.equal(reply.error.code, 'PROJECT_BUSY', JSON.stringify(reply.error));
        return;
      }
      resultId = reply.value.id;
      return resultId;
    }, { timeout: 20_000 }).toMatch(/^[0-9a-f-]{36}$/);
    const { files } = await value('metadataFiles', { ...selection, resultId, offset: 0, limit: 25 });
    const { asset } = files.find(file => file.asset.name === 'layered.pdf');
    const forensic = await value('metadataForensic', { ...selection, resultId, versionId: asset.versionId });
    assert.equal(forensic.pdfLayers?.rasterOnlyPages, 1);
    assert.deepEqual(forensic.pdfLayers.regions, []);
  }
  await assertFlattened();
  if (python) {
    const dump = 'from pxr import Sdf; import sys; print(Sdf.Layer.FindOrOpen(sys.argv[1]).ExportToString())';
    const flags = { windowsHide: true, encoding: 'utf8', timeout: 25_000 };
    assert.match(execFileSync(python, ['-I', '-c', dump, scene], flags), new RegExp(privateTitle));
    const content = execFileSync(python, ['-I', '-c', dump, path.join(project, 'exported', 'scene.USDC')], flags);
    assert.match(content, /def Xform "GeometryAnchor"/);
    assert(!content.includes(privateTitle));
  }
  const args = { projectId: graph.space.projectId, nodeId: report };
  const workbook = await value('datasetWorkbook', args);
  assert(JSON.stringify(workbook).includes('Media tag title'));
  assert(JSON.stringify(workbook).includes('Full'));
  assert(!JSON.stringify(workbook).includes(privateTitle));
  const completedSaves = () => page.evaluate(sink => window.cleanerTestEvents.filter(event =>
    event.nodeId === sink && event.status.state === 'done').length, sink);
  const beforeBalance = await completedSaves();
  await apply({ kind: 'editWorkflow', id, config: { mode: 'balance' } });
  await expect.poll(async () => JSON.parse((await value('view')).space.nodes.find(node => node.id === id).content.payload).config?.mode ?? 'balance')
    .toBe('balance');
  await button(article('Signal Button'), 'Send signal').click();
  await expect.poll(completedSaves, { timeout: 45_000 }).toBe(beforeBalance + 1);
  await assertFlattened();
  const exportedBefore = await readFile(path.join(project, 'exported', 'clip-0.MP4'));
  await writeFile(path.join(input, 'unsupported.bin'), 'unsupported file');
  await expect(cleaner.getByText((fileCount + 1) + ' files', { exact: true })).toBeVisible({ timeout: 8_000 });
  await button(article('Signal Button'), 'Send signal').click();
  await expect(cleaner.getByRole('alert')).toContainText(fileCount + ' of ' + (fileCount + 1) + ' files cleaned', { timeout: 45_000 });
  const events = await page.evaluate(() => window.cleanerTestEvents);
  const failure = events.findLast(event => event.nodeId === id && event.status.state === 'error');
  assert(failure);
  assert(!events.some(event => event.nodeId === sink && event.status.pulse === failure.status.pulse));
  assert.deepEqual(await readFile(path.join(project, 'exported', 'clip-0.MP4')), exportedBefore);
  assert(JSON.stringify(await value('datasetWorkbook', args)).includes('Unsupported'));
  const history = path.join(project, '.history');
  const records = (await readdir(history)).filter(name => name.includes('_metadata-cleaner_'));
  assert.equal(records.length, 3);
  const actions = await Promise.all(records.map(name => readFile(path.join(history, name), 'utf8')));
  assert(actions.some(line => line.includes('Metadata Cleaner') && line.includes('Success')));
  assert(actions.some(line => line.includes('Metadata Cleaner') && line.includes('Failed') && line.includes(failure.status.pulse)));
  await expect.poll(async () => {
    const { rows } = await value('logsPage', { before: null, query: args.projectId });
    const steps = rows.filter(row => row.summary === 'Run Metadata Cleaner');
    if (steps.length !== 3) return undefined;
    assert(!JSON.stringify(steps).includes(privateTitle));
    assert(!JSON.stringify(steps).includes('unsupported.bin'));
    const [warning, success] = steps;
    assert.equal(warning.error?.code, 'CLEAN_PARTIAL');
    assert.equal(warning.correlationId, failure.status.pulse);
    assert(warning.occurredAt > 0);
    assert(warning.details.durationMs > 0);
    return steps.map(row => [row.severity, row.details.cleaningMode, row.details.completed, row.details.failed]);
  }).toEqual([['warning', 'balance', fileCount, 1], ['info', 'balance', fileCount, 0], ['info', 'full', fileCount, 0]]);
  await openSpaceNode(page, page.locator('.react-flow__node[data-id="' + report + '"]'));
  await button(page.getByRole('group', { name: 'Worksheets' }), 'Metadata Cleaner').click();
  await expect(page.getByText('Media tag title', { exact: true }).first()).toBeVisible();
  await writeFile(path.join(run, 'observations.json'), JSON.stringify({ events, workbook }, null, 2));
  console.log('Metadata Cleaner Windows desktop PASS. Evidence: ' + run);
} catch (error) {
  console.error('Metadata Cleaner Windows desktop failed. Evidence: ' + run);
  throw error;
} finally {
  await app.close();
}
