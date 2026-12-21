import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import pdfLib from 'pdf-lib';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';
import { developmentMetadataEnvironment } from '../scripts/stage-metadata-tools.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
await mkdir(path.join(root, '.local', 'qualification'), { recursive: true });
const run = await mkdtemp(path.join(root, '.local', 'qualification', 'layout-export-'));
const project = path.join(run, 'Export studio');
const dirs = Object.fromEntries(['quick', 'images', 'presentation', 'data', 'inactive', 'all-copy'].map(name => [name, path.join(run, name)]));
await Promise.all(Object.values(dirs).map(dir => mkdir(dir)));
const app = await _electron.launch({ executablePath, args: [root], timeout: 25000,
  env: { ...process.env, ...await developmentMetadataEnvironment(), FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const window = await app.browserWindow(page);
  await window.evaluate(current => {
    current.setIgnoreMouseEvents(true);
    current.showInactive();
    current.webContents.setBackgroundThrottling(false);
  });
  await window.dispose();
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const choose = dir => app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, dir);
  const api = async (method, input) => {
    const result = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
    assert.ok(result.ok, JSON.stringify(result.error));
    return result.value;
  };
  await choose(run);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Export studio');
  await button(page, 'Create project').click();
  const { projectId } = (await api('view')).space;
  const apply = async change => api('apply', { projectId, change, baseRevision: (await api('view')).revision, operationId: randomUUID() });
  const portal = async (type, label, config, x) => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label, position: { x, y: 100 }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify({ config }),
    } } });
    return id;
  };
  const connect = (from, out, to, input) => apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: from, portId: out }, target: { nodeId: to, portId: input } });
  const picture = path.join(run, 'Source.png');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2500;
    canvas.height = 40;
    const context = canvas.getContext('2d');
    context.fillStyle = '#1954cf';
    context.fillRect(0, 0, 2500, 40);
    context.fillStyle = '#fa5c41';
    context.fillRect(2490, 0, 10, 40);
    return canvas.toDataURL().split(',')[1];
  });
  await writeFile(picture, Buffer.from(png, 'base64'));
  await choose(picture);
  await button(page, 'Import files').click();
  const asset = async () => (await api('view')).space.nodes.find(node => node.content.kind === 'asset');
  await expect.poll(asset).toBeTruthy();
  const source = (await asset()).id;
  const item = (kind, name, x, y, width, height, extra = {}) => ({ id: randomUUID(), kind, name, text: name,
    x, y, width, height, fill: '#1954cf', ...extra });
  const frame = (name, x, width, height, items) => ({ id: randomUUID(), name, x, y: 0, width, height, fill: '#ffffff', items });
  const cardA = frame('Cover', 0, 320, 200, [
    item('text', 'Title', 10, 10, 100, 30, { fontSize: 20 }),
    item('rectangle', 'Panel', 140, 15, 75, 35, { radius: 6, opacity: 60 }),
  ]);
  const cardB = frame('Contents', 400, 240, 360, [item('ellipse', 'Symbol', 20, 20, 90, 90)]);
  const cardC = frame('Native pixels', 750, 2500, 40, [item('image', 'Source', 0, 0, 2500, 40, { source })]);
  const layout = await portal('layout', 'Layout', { canvas: JSON.stringify([cardA, cardB, cardC]) }, 250);
  const signal = await portal('signal-button', 'Signal Button', {}, 475);
  const saver = await portal('saver', 'Saver', { folder: dirs['all-copy'] }, 700);
  await connect(source, 'file', layout, 'files');
  await connect(signal, 'signal', layout, 'trigger');
  await connect(layout, 'files', saver, 'files');
  await connect(layout, 'signal', saver, 'trigger');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  const canvasCard = page.locator(`.react-flow__node[data-id="${layout}"]`);
  const openLayout = async () => { await canvasCard.dblclick(); await expect(pane).toBeVisible(); };
  const pane = page.locator('.layout-plain');
  await expect(canvasCard.getByText('Framework', { exact: true })).toBeVisible();
  assert.equal((await api('view')).space.nodes.find(node => node.id === layout).label, 'Layout');
  await openLayout();
  await expect(pane).toHaveAttribute('aria-label', 'Framework');
  const manager = pane.getByRole('complementary', { name: 'Export Manager', exact: true });
  await expect(manager).toBeHidden();
  const layers = pane.getByRole('complementary', { name: 'Layers' });
  await button(layers, 'Native pixels').click();
  async function quick(format, expected) {
    await choose(dirs.quick);
    await button(pane, 'Export frames').click();
    const popup = pane.getByRole('dialog', { name: 'Quick export' });
    await expect(popup.getByLabel('Frames')).toHaveValue('selected');
    await popup.getByLabel('Format').selectOption(format);
    await button(popup, 'Choose folder and export').click();
    await expect.poll(() => readdir(dirs.quick), { timeout: 30000 }).toContain(expected);
    await expect(button(pane, 'Export frames')).toBeEnabled();
  }
  await quick('svg', 'Native pixels.svg');
  const svg = await readFile(path.join(dirs.quick, 'Native pixels.svg'), 'utf8');
  const embedded = Buffer.from(svg.match(/href="data:image\/png;base64,([^"]+)/)[1], 'base64');
  assert.equal(embedded.readUInt32BE(16), 2500);
  assert.equal(embedded.readUInt32BE(20), 40);
  for (const format of ['jpeg', 'webp', 'tiff', 'pdf']) await quick(format, 'Native pixels.' + format);
  const layoutPayload = async () => {
    const node = (await api('view')).space.nodes.find(node => node.id === layout);
    return JSON.parse(node.content.payload);
  };
  const published = async () => (await layoutPayload()).output ?? [];
  assert.deepEqual(await published(), [], 'quick export must use the chosen directory without publishing a Files batch');
  assert.deepEqual(await readdir(dirs['all-copy']), []);

  await button(pane, 'Show Export Manager').click();
  async function createJob(name, kind, directory, selected, format) {
    await button(manager, 'Add job').click();
    const nameInput = manager.getByLabel('Job name');
    await nameInput.fill(name);
    const job = manager.getByRole('region', { name, exact: true });
    await job.getByLabel('Job type').selectOption(kind);
    if (format) await job.getByLabel('Format').selectOption(format);
    for (const frame of [cardA, cardB, cardC]) {
      await job.getByRole('checkbox', { name: frame.name, exact: true }).setChecked(selected.includes(frame));
    }
    await choose(directory);
    await button(job, 'Choose folder').click();
    await expect(job.getByText(directory, { exact: true })).toBeVisible();
    return job;
  }
  const images = await createJob('Raster frames', 'images', dirs.images, [cardA, cardC], 'png');
  await button(images, 'Run job').click();
  await expect.poll(() => readdir(dirs.images), { timeout: 30000 }).toEqual(['Cover.png', 'Native pixels.png']);
  await expect.poll(async () => (await published()).length).toBe(2);
  const rendered = await readFile(path.join(dirs.images, 'Native pixels.png'));
  assert.equal(rendered.readUInt32BE(16), 2500, 'PNG must use the whole frame at its native dimensions');
  assert.equal(rendered.readUInt32BE(20), 40);
  await images.getByRole('checkbox', { name: 'Active' }).check();

  const presentation = await createJob('Presentation', 'presentation', dirs.presentation, [cardA, cardB]);
  await presentation.getByLabel('PDF filename').fill('Review');
  await button(presentation, 'Move page 2 up').click();
  await presentation.getByRole('checkbox', { name: 'Active' }).check();
  const data = await createJob('Specifications', 'layout-data', dirs.data, [cardA, cardB]);
  await data.getByRole('checkbox', { name: 'Active' }).check();
  await createJob('Inactive', 'images', dirs.inactive, [cardB], 'svg');

  await button(manager, 'Run active (3)').click();
  await expect.poll(async () => (await published()).length, { timeout: 45000 }).toBe(5);
  await expect(button(manager, 'Run active (3)')).toBeEnabled();
  const review = await pdfLib.PDFDocument.load(await readFile(path.join(dirs.presentation, 'Review.pdf')));
  assert.deepEqual(review.getPages().map(page => [Math.round(page.getWidth()), Math.round(page.getHeight())]), [[180, 270], [240, 150]]);
  const specification = JSON.parse(await readFile(path.join(dirs.data, 'Cover.json'), 'utf8'));
  assert.equal(specification.unit, 'px');
  assert.equal(specification.elements[0].settings.typography.fontSize, 20);
  assert.equal(specification.elements[1].settings.opacity, 60);
  assert.equal(specification.elements[0].spacingToElements[0].horizontalGap, 30);
  assert.equal(specification.elements[0].spacingToElements[0].verticalGap, -25);
  assert.deepEqual(await readdir(dirs.inactive), []);

  // Signal must rerun the persisted jobs and forward their Files to the downstream Saver.
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await expect(pane).toBeHidden();
  const triggered = await api('runWorkflow', { projectId, nodeId: signal });
  assert.equal(triggered.failed, 0);
  assert.equal(triggered.success, 2);
  assert.deepEqual(await readdir(dirs['all-copy']), ['Contents.json', 'Cover.json', 'Cover.png', 'Native pixels.png', 'Review.pdf']);
  assert.deepEqual(await readFile(path.join(dirs['all-copy'], 'Native pixels.png')), await readFile(path.join(dirs.images, 'Native pixels.png')));
  assert.deepEqual(await readFile(path.join(dirs['all-copy'], 'Review.pdf')), await readFile(path.join(dirs.presentation, 'Review.pdf')));
  assert.deepEqual(await readdir(dirs.inactive), []);
  await openLayout();
  await expect(manager).toBeVisible();
  await expect(button(manager, 'Run active (3)')).toBeEnabled();
  await button(manager, 'Render frames').click();
  await expect.poll(async () => (await published()).length).toBe(3);

  const conflict = await createJob('Conflicting destination', 'images', dirs.images, [cardA], 'png');
  await conflict.getByRole('checkbox', { name: 'Active' }).check();
  const activeJobs = async () => JSON.parse((await layoutPayload()).config.layoutJobs).filter(job => job.active);
  await expect.poll(async () => (await activeJobs()).length).toBe(4);
  const partial = await api('runWorkflow', { projectId, nodeId: signal });
  assert.equal(partial.failed, 1);
  assert.equal(partial.success, 0);
  await expect.poll(async () => (await published()).length).toBe(5);
  for (const name of ['Conflicting destination', 'Specifications', 'Presentation', 'Raster frames']) {
    await manager.getByRole('region', { name, exact: true }).getByRole('checkbox', { name: 'Active' }).uncheck();
  }
  await expect(button(manager, 'Run active (0)')).toBeDisabled();
  await button(page.getByRole('navigation', { name: 'Workspace path' }), 'Back').click();
  await expect.poll(async () => (await activeJobs()).length).toBe(0);
  const skipped = await api('runWorkflow', { projectId, nodeId: signal });
  assert.equal(skipped.failed, 0);
  assert.equal(skipped.success, 0);

  const history = path.join(project, '.history');
  const entries = (await readdir(history)).filter(name => name.includes('_layout-export_'));
  const records = await Promise.all(entries.map(name => readFile(path.join(history, name), 'utf8')));
  assert.ok(records.some(event => event.includes(triggered.pulse) && event.includes('Run active jobs') && event.includes('Success')));
  assert.ok(records.some(event => event.includes(partial.pulse) && event.includes('Run active jobs') && event.includes('Failed')));

  await chromeCommand(page, 'File', 'Settings');
  const searchSettings = page.getByRole('searchbox', { name: 'Search settings' });
  await searchSettings.fill('Rulers and guides');
  await searchSettings.press('Enter');
  await expect(page.getByRole('heading', { name: 'Workspace', exact: true })).toBeVisible();
  await button(page, 'View Framework logs').click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:framework');
  const events = (component = 'framework') => api('logsPage', { before: null, query: 'component:' + component, limit: 200 });
  await expect.poll(async () => (await events()).rows.find(row => row.correlationId === partial.pulse)?.error?.code)
    .toBe('LAYOUT_EXPORT_PARTIAL');
  const { rows } = await events();
  const step = rows.find(row => row.correlationId === partial.pulse);
  assert.equal(step.severity, 'warning');
  assert.equal(step.component, 'Framework');
  assert.equal((await events('layout')).rows.find(row => row.correlationId === partial.pulse).id, step.id);
  assert.equal(step.details.completed, 5);
  assert.equal(step.details.failed, 1);
  for (const operation of ['layoutSave', 'layoutQuickExport', 'layoutExportJob', 'layoutExportActive', 'layoutRenderFrames', 'layoutExportSkipped']) {
    assert.ok(rows.some(row => row.details?.operation === operation), operation);
  }
  assert.ok(rows.some(row => row.correlationId === triggered.pulse && row.details?.trigger === 'signal-button'));
  assert.ok(!JSON.stringify(rows).includes('Conflicting destination'), 'diagnostics must omit job names');
  assert.ok(!JSON.stringify(rows).includes(dirs.images), 'diagnostics must omit export folders');

  await chromeCommand(page, 'File', 'Documentation');
  await page.getByRole('searchbox', { name: 'Search documentation' }).fill('Export Manager');
  const topics = page.getByRole('list', { name: 'Matching topics' });
  await topics.getByRole('button', { name: /Compose on a free canvas/ }).click();
  await expect(page.getByRole('heading', { name: 'Framework', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Export and Files output', exact: true })).toBeVisible();
  await expect(page.getByText('Quick export leaves the Files port unchanged.', { exact: false })).toBeVisible();
  console.log('Layout exports, Signal, Files, partial and skipped diagnostics, history, settings and documentation PASS:', run);
} finally {
  const timeout = setTimeout(() => { if (app.process().exitCode === null) app.process().kill(); }, 4500);
  await app.close().catch(() => {});
  clearTimeout(timeout);
}
