import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'dataset-signal-'));
const title = 'Dataset Signal';
const project = path.join(run, title);
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe'));
const sheet = (name, text) => ({ name, header: true, columns: [{ name: 'Text', kind: 'string' }],
  rows: [{ id: randomUUID(), cells: [text] }] });
let revision;
let app;

async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function portal(type, label, x, y, payload) {
  const id = randomUUID();
  await apply({ kind: 'add', node: {
    id, label, position: { x, y }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
    },
  } });
  return id;
}
async function connect(source, output, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: source, portId: output }, target: { nodeId: target, portId: input } });
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  const button = await portal('signal-button', 'Signal Button', 0, 0, { config: { mode: 'manual' } });
  const dataset = await portal('dataset', 'Dataset', 270, 0, { workbook: { title: 'Workbook', sheets: [
    sheet('Местный лист', 'Привет, "Forge"'), sheet('Formula | notes', '=1+1'),
    { name: 'Empty', header: false, columns: [], rows: [] },
  ] } });
  const linked = await portal('dataset', 'Linked source', 0, 260, { workbook: { title: 'Source', sheets: [sheet('Linked', 'from data')] } });
  const pool = await portal('pool', 'Pool', 520, 0, null);
  const saver = await portal('saver', 'Saver', 760, 0, { config: { folder: 'csv' } });
  const direct = await portal('saver', 'Direct Saver', 500, 270, { config: { folder: 'fallback' } });
  const outputDirectory = await portal('directory', 'Export folder', 250, 300, { folder: ['direct'] });
  await connect(linked, 'rows', dataset, 'data');
  await connect(button, 'signal', dataset, 'trigger');
  await connect(dataset, 'files', pool, 'assets');
  await connect(pool, 'out', saver, 'files');
  await connect(dataset, 'files', direct, 'files');
  await connect(dataset, 'signal', saver, 'trigger');
  await connect(dataset, 'signal', direct, 'trigger');
  await connect(outputDirectory, 'path', direct, 'exportPath');
  assert.deepEqual((await request({ kind: 'poolContents', nodeId: pool })).files, []);
  await core.close();

  app = await _electron.launch({ executablePath, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  const page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const fire = () => page.getByRole('button', { name: 'Send signal', exact: true }).click();
  await expect(card(dataset).getByText('Signal', { exact: true })).toHaveCount(2);
  await expect(card(dataset).getByText('Files', { exact: true })).toBeVisible();
  await fire();
  await expect(card(dataset).getByText('4 CSV files ready')).toBeVisible({ timeout: 20_000 });
  await expect(card(pool).getByText('4 files', { exact: true })).toBeVisible();
  const sheetFiles = ['01-Местный лист.csv', '02-Formula _ notes.csv', '03-Empty.csv', '04-Linked.csv'];
  for (const target of ['csv', 'direct']) {
    const output = path.join(project, target);
    await expect.poll(() => readdir(output).then(names => names.sort(), () => [])).toEqual(sheetFiles);
    const read = filename => readFile(path.join(output, filename), 'utf8');
    assert.equal(await read(sheetFiles[0]), '"Text"\r\n"Привет, ""Forge"""\r\n');
    assert.equal(await read(sheetFiles[1]), '"Text"\r\n"text: =1+1"\r\n');
    assert.equal(await read(sheetFiles[2]), '');
    assert.equal(await read(sheetFiles[3]), '"Text"\r\n"from data"\r\n');
  }
  await expect(card(saver).getByText('Done', { exact: true })).toBeVisible();
  await expect(card(direct).getByText('Done', { exact: true })).toBeVisible();
  await page.evaluate(async dataset => {
    const state = await window.forge.project.view();
    if (!state.ok) throw new Error(state.error.message);
    const { revision, space } = state.value;
    const edit = await window.forge.project.apply({ baseRevision: revision, projectId: space.projectId,
      operationId: crypto.randomUUID(), change: { kind: 'editDataset', id: dataset,
        edit: { kind: 'setCells', sheet: 0, row: 1, column: 0, values: [['Updated']] } } });
    if (!edit.ok) throw new Error(edit.error.message);
  }, dataset);
  await fire();
  for (const target of ['csv', 'direct']) {
    const output = path.join(project, target, sheetFiles[0]);
    await expect.poll(() => readFile(output, 'utf8')).toBe('"Text"\r\n"Updated"\r\n');
  }
  await expect(card(saver).getByText('Done', { exact: true })).toBeVisible();
  await expect(card(pool).getByText('4 files', { exact: true })).toBeVisible();
  const outputPath = card(direct).getByRole('textbox', { name: 'Export path', exact: true });
  await expect(outputPath).toHaveValue('root/direct');
  const useSubfolder = card(direct).getByRole('checkbox', { name: 'Save in subfolder' });
  const subfolder = card(direct).getByLabel('Subfolder', { exact: true });
  await expect(subfolder).toHaveCount(0);
  await useSubfolder.click();
  await expect(subfolder).toHaveCSS('border-top-width', '0px');
  await subfolder.fill('final/v2');
  await subfolder.press('Enter');
  await expect(useSubfolder).toBeEnabled();
  await expect(outputPath).toHaveValue('root/direct');
  await fire();
  const nested = path.join(project, 'direct', 'final', 'v2');
  await expect.poll(() => readdir(nested).then(names => names.sort(), () => [])).toEqual(sheetFiles);
  assert.equal(await readFile(path.join(nested, sheetFiles[0]), 'utf8'), '"Text"\r\n"Updated"\r\n');
  await expect(card(direct).getByText('Done', { exact: true })).toBeVisible();
  await useSubfolder.click();
  await expect(subfolder).toHaveCount(0);
  await useSubfolder.click();
  await expect(subfolder).toHaveValue('final/v2');
  await expect.poll(async () => (await page.evaluate(() => window.forge.project.logsPage({
    before: null, query: 'component:Dataset',
  }))).value?.rows.filter(row => row.summary === 'Export Dataset worksheets from Signal').length).toBe(3);
  const evidence = { outcome: 'PASS', run, files: sheetFiles, directSaver: true, poolSaver: true, repeatSignal: true,
    nestedUnderLinkedPath: true, disabledSubfolderKeepsItsName: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  await app?.close();
  await core.close();
}
