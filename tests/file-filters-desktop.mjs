import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { assetExtensions, supportedAssetFormats } from '../apps/desktop/asset-formats.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'file-filters-'));
const project = path.join(run, 'File filters');
const input = path.join(project, 'inputs');
const app = await _electron.launch({ executablePath: electron, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });

try {
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(window => { window.show(); window.webContents.setBackgroundThrottling(false); });
  await window.dispose();
  const choose = files => app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
  }, files);
  const call = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  async function value(method, input) {
    const reply = await call(method, input);
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  }
  const button = (owner, name) => owner.getByRole('button', { name, exact: true });
  await choose([run]);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('File filters');
  await button(page, 'Create project').click();
  const first = await value('view');
  const projectId = first.space.projectId;
  async function apply(change) {
    const { revision } = await value('view');
    return value('apply', { projectId, baseRevision: revision, operationId: randomUUID(), change });
  }
  async function add(type, label, payload = {}) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label, position: { x: 1300, y: 100 }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
    } } });
    return id;
  }
  async function connect(from, portId, to, inputId) {
    const id = randomUUID();
    await apply({ kind: 'connect', id, source: { nodeId: from, portId }, target: { nodeId: to, portId: inputId } });
    return id;
  }
  const outputs = () => value('fileFilterPorts', { projectId });
  const linked = (targetId, linkId, sourceRevision) => ({ projectId, targetId, linkId, offset: 0, limit: 100, sourceRevision });
  const inventory = (targetId, linkId) => value('linkedAssets', linked(targetId, linkId));

  await button(page, 'Add object').click();
  const items = page.getByRole('menu', { name: 'Add object', exact: true }).getByRole('menuitem');
  await expect(items.first()).toBeVisible();
  const icons = await items.evaluateAll(buttons => buttons.map(item => ({
    label: item.textContent.trim(), shape: item.querySelector('svg')?.innerHTML,
  })));
  const shapes = new Map();
  for (const { label, shape } of icons) {
    assert(shape, `Missing icon for ${label}`);
    assert(!shapes.has(shape), `${label} repeats the icon for ${shapes.get(shape)}`);
    shapes.set(shape, label);
  }
  await chromeCommand(page, 'Add object', 'Add File Type Filter');
  await chromeCommand(page, 'Add object', 'Add File Extension Filter');
  const card = name => page.getByRole('article', { name, exact: true });
  const typeCard = card('File Type Filter');
  const extensionCard = card('File Extension Filter');
  const port = (card, name) => card.locator(`.space-port.source[data-handleid="${name}"]`);
  for (const item of [typeCard, extensionCard]) {
    await expect(item.getByText('No matching files')).toBeVisible();
    await expect(item.locator('.space-port.source')).toHaveCount(0);
    await expect(item.locator('.space-port.target')).toHaveCount(1);
  }
  const { space } = await value('view');
  const type = space.nodes.find(node => node.content.typeId === 'forge.file-type-filter').id;
  const extension = space.nodes.find(node => node.content.typeId === 'forge.file-extension-filter').id;
  const directory = await add('directory', 'Input folder', { folder: ['inputs'] });
  const pool = await add('pool', 'Mixed collection', null);
  const saver = await add('saver', 'PNG Export', { config: { folder: 'docs_structured/png' } });
  const chained = await add('file-extension-filter', 'Table extensions');
  const tablePool = await add('pool', 'Filtered tables', null);
  const dataset = await add('dataset', 'CSV Dataset', { columns: [], rows: [] });
  await mkdir(input);
  const image = await readFile(path.join(root, 'tests/fixtures/forge-test-grid.png'));
  const names = ['frame.PNG', 'second.png', 'still.JPEG', 'still.jpg', 'sensor.RAF', 'movie.MOV', 'sound.WAV', 'document.PDF',
    'image.SVG', 'data.CSV', 'backup.7Z', 'module.DLL', 'face.WOFF2', 'scene.USDZ', 'unknown.unsupported'];
  for (const name of names) {
    await writeFile(path.join(input, name), name.toLowerCase().endsWith('.png') ? image :
      name === 'data.CSV' ? 'name,value\nentry,123\n' : 'File filter routing fixture');
  }
  const imported = path.join(run, 'note.md');
  await writeFile(imported, '# Imported note\n');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await choose([imported]);
  await button(page, 'Import files').click();
  await expect.poll(async () => (await value('view')).space.nodes.some(node => node.content.kind === 'asset')).toBe(true);
  const file = (await value('view')).space.nodes.find(node => node.content.kind === 'asset').id;

  await connect(directory, 'files', type, 'files');
  const directoryToPool = await connect(directory, 'files', pool, 'assets');
  await connect(pool, 'out', extension, 'files');
  await connect(file, 'file', extension, 'files');
  await connect(type, 'tables', chained, 'files');
  await connect(chained, 'csv', tablePool, 'assets');
  await connect(chained, 'csv', dataset, 'data');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button(page, 'Fit all').click();
  await expect(typeCard.locator('.space-port.source')).toHaveCount(11);
  await expect(port(extensionCard, 'md')).toHaveCount(1);
  const groups = await outputs();
  assert.deepEqual(groups[type].outputs.map(output => output.id), ['images', 'raw', 'video', 'audio', 'documents', 'vector',
    'tables', 'archives', 'windows', 'fonts', 'models']);
  assert.equal(groups[type].outputs[0].count, 4);
  assert.deepEqual(groups[extension].outputs.map(output => output.id), ['7z', 'csv', 'dll', 'jpeg', 'jpg', 'md', 'mov', 'pdf', 'png',
    'raf', 'svg', 'usdz', 'wav', 'woff2']);
  assert.equal(groups[extension].outputs.find(output => output.id === 'png').count, 2);
  const tables = await value('poolContents', { projectId, nodeId: tablePool });
  assert.deepEqual(tables.files.map(file => file.name), ['inputs/data.CSV']);
  const workbook = await value('datasetWorkbook', { projectId, nodeId: dataset });
  assert(workbook.workbook.sheets.some(sheet => sheet.rows.some(row => row.cells.includes('123'))));

  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  await links.getByLabel('Source port').selectOption(extension + ':png');
  await links.getByLabel('Target port').selectOption(saver + ':files');
  await button(links, 'Connect').click();
  await expect.poll(async () => (await value('view')).space.links.some(link => link.source.nodeId === extension && link.target.nodeId === saver)).toBe(true);
  const pngLink = (await value('view')).space.links.find(link => link.source.nodeId === extension && link.target.nodeId === saver).id;
  const before = await inventory(saver, pngLink);
  assert.deepEqual(before.items.map(file => file.name), ['inputs/frame.PNG', 'inputs/second.png']);
  const assetCount = (await readdir(path.join(project, 'assets'))).length;

  await unlink(path.join(input, 'frame.PNG'));
  await unlink(path.join(input, 'second.png'));
  await expect(port(extensionCard, 'png')).toHaveCount(0);
  assert.equal((await inventory(saver, pngLink)).total, 0);
  assert.equal((await call('linkedAssets', linked(saver, pngLink, before.sourceRevision))).error.code, 'SOURCE_CHANGED');
  await unlink(path.join(input, 'backup.7Z'));
  await expect(port(typeCard, 'archives')).toHaveCount(0);
  await expect(port(extensionCard, '7z')).toHaveCount(0);
  await writeFile(path.join(input, 'backup.rar'), 'Replacement archive');
  await expect(port(typeCard, 'archives')).toHaveCount(1);
  await expect(port(extensionCard, 'rar')).toHaveCount(1);
  const replacement = Buffer.concat([image, Buffer.from('updated fixture')]);
  await writeFile(path.join(input, 'frame.PNG'), replacement);
  await writeFile(path.join(input, 'new.docx'), 'New extension');
  await expect(port(extensionCard, 'png')).toHaveCount(1);
  await expect(port(extensionCard, 'docx')).toHaveCount(1);
  assert.notEqual((await inventory(saver, pngLink)).items[0].versionId, before.items[0].versionId);
  const revisionBeforeUpdate = (await outputs())[extension].revision;
  const latest = Buffer.concat([replacement, Buffer.from(' updated again')]);
  await writeFile(path.join(input, 'frame.PNG'), latest);
  await expect.poll(async () => (await outputs())[extension].revision).not.toBe(revisionBeforeUpdate);

  const nested = path.join(input, 'archive', 'reports');
  await mkdir(nested, { recursive: true });
  await writeFile(path.join(nested, 'frame.PNG'), image);
  await writeFile(path.join(nested, 'second.png'), replacement);
  await apply({ kind: 'disconnect', id: directoryToPool });
  await connect(type, 'images', pool, 'assets');
  assert.deepEqual((await inventory(saver, pngLink)).items.map(file => file.name), [
    'inputs/archive/reports/frame.PNG', 'inputs/archive/reports/second.png', 'inputs/frame.PNG',
  ]);
  const saved = await value('runWorkflow', { projectId, nodeId: saver });
  assert.equal(saved.success, 1);
  const destination = path.join(project, 'docs_structured', 'png');
  assert.deepEqual((await readdir(destination)).sort(), ['frame.PNG', 'second.png']);
  assert.deepEqual(await readFile(path.join(destination, 'frame.PNG')), latest);
  assert.deepEqual(await readFile(path.join(destination, 'second.png')), replacement);
  assert.equal((await readdir(path.join(project, 'assets'))).length, assetCount);

  const conversion = path.join(project, 'conversion');
  await mkdir(conversion);
  await writeFile(path.join(conversion, 'clip.txt'), 'First conversion\n');
  const conversionInput = await add('directory', 'Conversion input', { folder: ['conversion'] });
  const converter = await add('converter', 'Text converter', { config: { rules: 'txt -> md' } });
  const generated = await add('file-extension-filter', 'Generated extensions');
  const convertedSaver = await add('saver', 'Converted export', { config: { folder: 'converted' } });
  const signal = await add('signal-button', 'Convert and save');
  await connect(conversionInput, 'files', converter, 'files');
  await connect(converter, 'files', generated, 'files');
  assert.deepEqual((await outputs())[generated].outputs, []);
  assert.equal((await value('runWorkflow', { projectId, nodeId: converter })).success, 1);
  assert.deepEqual((await outputs())[generated].outputs.map(output => output.id), ['md']);
  await connect(generated, 'md', convertedSaver, 'files');
  await connect(signal, 'signal', converter, 'trigger');
  await connect(signal, 'signal', convertedSaver, 'trigger');
  await writeFile(path.join(conversion, 'clip.txt'), 'Latest conversion content\n');
  const converted = await value('runWorkflow', { projectId, nodeId: signal });
  assert.equal(converted.success, 2);
  assert.equal(converted.failed, 0);
  assert.equal(await readFile(path.join(project, 'converted', 'clip.md'), 'utf8'), 'Latest conversion content\n');

  const matrix = path.join(project, 'format-matrix');
  await mkdir(matrix);
  const supported = [...new Set(supportedAssetFormats.flatMap(assetExtensions))].sort();
  for (const suffix of supported) await writeFile(path.join(matrix, 'fixture.' + suffix), 'Routing fixture');
  const matrixSource = await add('directory', 'All supported extensions', { folder: ['format-matrix'] });
  const matrixTypes = await add('file-type-filter', 'Type matrix');
  const matrixExtensions = await add('file-extension-filter', 'Extension matrix');
  await connect(matrixSource, 'files', matrixTypes, 'files');
  await connect(matrixSource, 'files', matrixExtensions, 'files');
  const matrixResult = await outputs();
  assert.equal(matrixResult[matrixTypes].outputs.length, 11);
  assert.equal(matrixResult[matrixTypes].outputs.reduce((total, output) => total + output.count, 0), supported.length);
  assert.deepEqual(matrixResult[matrixExtensions].outputs.map(output => output.id), supported);
  console.log(`Space menu, ${icons.length} unique icons, 11 file groups, ${supported.length} extensions and live routing PASS. Evidence: ${run}`);
} finally {
  await app.close();
}
