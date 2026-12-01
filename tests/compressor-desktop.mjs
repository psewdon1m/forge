import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'compressor-'));
const name = 'Compressor test';
const folder = path.join(run, name);
const assets = path.join(folder, 'input');
const output = path.join(folder, 'delivery');
const picture = path.join(root, 'tests', 'fixtures', 'forge-test-grid.png');
const archiveName = 'Batch proof';
const contents = Buffer.from('Forge test attachment\n'.repeat(25_000));
const opaqueContents = Buffer.from('A separate attachment with an unrecognized extension.');
const noteName = '\u0417\u0430\u043c\u0435\u0442\u043a\u0430.txt';
const app = await _electron.launch({ executablePath: electron, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
try {
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow, dialog }, location) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [location] });
    BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).showInactive();
  }, run);
  page.setDefaultTimeout(10_000);
  const button = name => page.getByRole('button', { name, exact: true });
  const api = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const value = async (method, input) => {
    const reply = await api(method, input);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  };
  const view = () => value('view');
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill(name);
  await button('Create project').click();
  const { projectId } = (await view()).space;
  await mkdir(path.join(assets, 'subfolder'), { recursive: true });
  await copyFile(picture, path.join(assets, 'frame.png'));
  await writeFile(path.join(assets, 'subfolder', noteName), contents);
  await writeFile(path.join(assets, 'data.opaque'), opaqueContents);
  const apply = async change => api('apply', { projectId, change, baseRevision: (await view()).revision, operationId: randomUUID() });
  async function portal(type, label, x, y, payload) {
    const id = randomUUID();
    const result = await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
      kind: 'portal', typeId: 'forge.' + type, plainId: randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload),
    } } });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    return id;
  }
  const directory = await portal('directory', 'Directory', 0, 0, { folder: ['input'] });
  const signal = await portal('signal-button', 'Signal Button', 0, 350, {});
  const gallery = await portal('gallery', 'Gallery', 350, 350, { items: [] });
  const compressor = await portal('compressor', 'Compressor', 350, 0, {});
  const saver = await portal('saver', 'Saver', 760, 0, { config: { folder: 'delivery', suffix: 'v1' } });
  const connect = (source, sourcePort, target, targetPort) => apply({ kind: 'connect', id: randomUUID(),
    source: { nodeId: source, portId: sourcePort }, target: { nodeId: target, portId: targetPort },
  });
  const rejected = await connect(gallery, 'images', compressor, 'files');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, 'LINK_INCOMPATIBLE');
  for (const edge of [
    [directory, 'files', compressor, 'files'], [signal, 'signal', compressor, 'trigger'],
    [compressor, 'files', saver, 'files'], [compressor, 'signal', saver, 'trigger'],
  ]) {
    const linked = await connect(...edge);
    assert.equal(linked.ok, true, JSON.stringify(linked.error));
  }
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button('Fit all').click();
  const card = page.locator('.react-flow__node[data-id="' + compressor + '"]');
  const saverCard = page.locator('.react-flow__node[data-id="' + saver + '"]');
  for (const workflowCard of [card, saverCard]) {
    for (const input of ['files', 'trigger']) {
      const handle = workflowCard.locator('.react-flow__handle.target[data-handleid="' + input + '"]');
      await expect(handle.locator('.space-port-circle > circle')).toBeVisible();
      const size = await handle.evaluate(element => {
        const { width, height } = getComputedStyle(element);
        return [parseFloat(width), parseFloat(height)];
      });
      for (const dimension of size) expect(dimension).toBeCloseTo(8.4, 1);
      await expect(handle).toHaveAttribute('data-connected', 'true');
    }
    await expect(workflowCard.locator('.react-flow__handle.source[data-handleid="signal"]')).toHaveCSS('border-radius', '0px');
  }
  await expect(saverCard.locator('.react-flow__handle.target[data-handleid="exportPath"]')).toHaveCSS('border-radius', '0px');
  await expect(saverCard.getByRole('combobox')).toHaveCount(0);
  const mode = card.getByRole('combobox', { name: 'Mode', exact: true });
  const container = card.getByRole('combobox', { name: 'Container', exact: true });
  const profile = card.getByRole('combobox', { name: 'Compression', exact: true });
  const archive = card.getByLabel('Archive name');
  await expect(mode).toHaveValue('files');
  await expect(profile).toHaveValue('balanced');
  await expect(archive).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^(Run|Save)$/ })).toHaveCount(0);
  await expect(mode).toHaveCSS('border-top-width', '0px');
  await expect(mode).toHaveCSS('border-bottom-width', '1px');
  await page.evaluate(({ compressor, saver }) => {
    window.compressorEvents = [];
    window.saverResult = null;
    window.forge.project.onWorkflow(event => {
      if (event.nodeId === compressor && event.status) window.compressorEvents.push(event.status);
      if (event.nodeId === saver && ['done', 'error'].includes(event.status?.state)) window.saverResult = event.status;
    });
  }, { compressor, saver });
  const config = async () => JSON.parse((await view()).space.nodes.find(node => node.id === compressor).content.payload).config;
  async function runAndWait(file, expectedState = 'done') {
    await page.evaluate(() => { window.compressorEvents.length = 0; window.saverResult = null; });
    const pulse = button('Send signal');
    await expect(pulse).toBeEnabled();
    await pulse.click();
    await expect.poll(() => page.evaluate(() => Boolean(window.saverResult ||
      window.compressorEvents.some(event => event.state === 'error'))), { timeout: 30_000 }).toBe(true);
    const saverResult = await page.evaluate(() => window.saverResult ||
      window.compressorEvents.find(event => event.state === 'error'));
    assert.equal(saverResult.state, expectedState, saverResult.detail);
    if (expectedState === 'error') return saverResult;
    assert((await stat(file)).isFile());
    await expect(card.getByLabel('Compression progress')).toHaveAttribute('value', '100');
    await expect(card.getByText(/Elapsed/)).toBeVisible();
    const events = await page.evaluate(() => window.compressorEvents);
    assert(events.some(event => event.state === 'running' && event.compression?.phase === 'preparing'));
    assert(events.some(event => event.state === 'running' && Number.isFinite(event.compression?.remainingMs)));
    assert(events.some(event => event.state === 'done' && event.compression?.finishedAt));
  }
  const savedOpaque = path.join(output, 'data_v1.opaque');
  const savedNote = path.join(output, noteName.replace('.txt', '_v1.txt'));
  const expectedFiles = ['data_v1.opaque', 'frame_v1.png', path.basename(savedNote)].sort();
  await mkdir(output, { recursive: true });
  await writeFile(savedOpaque, 'Old attachment');
  await mkdir(savedNote);
  assert.match((await runAndWait(savedNote, 'error')).detail, /Only a regular file can be replaced/);
  assert.equal(await readFile(savedOpaque, 'utf8'), 'Old attachment');
  assert.deepEqual((await readdir(output)).sort(), ['data_v1.opaque', path.basename(savedNote)].sort());
  await rmdir(savedNote);
  await writeFile(savedNote, 'Old note');
  await runAndWait(savedOpaque);
  assert.deepEqual((await readdir(output)).sort(), expectedFiles);
  assert.deepEqual(await readFile(savedOpaque), opaqueContents);
  assert.deepEqual(await readFile(savedNote), contents);
  assert((await stat(path.join(output, 'frame_v1.png'))).size <= (await stat(picture)).size);
  await runAndWait(savedOpaque);
  assert.deepEqual((await readdir(output)).sort(), expectedFiles);
  assert.equal((await readdir(path.join(folder, 'assets'))).filter(name => name.endsWith('.bin')).length, 1);

  await mode.selectOption('archive');
  await expect(container).toHaveValue('zip');
  await expect(archive).toBeVisible();
  await archive.fill(archiveName);
  await archive.press('Enter');
  await expect.poll(async () => (await config())?.name).toBe(archiveName);
  await profile.selectOption('size');
  await expect.poll(async () => (await config())?.profile).toBe('size');
  const formats = ['zip', '7z', ...(process.env.FORGE_RAR ? ['rar'] : [])];
  for (const format of formats) {
    if (format !== 'zip') {
      await container.selectOption(format);
      await expect.poll(async () => (await config())?.archiveFormat).toBe(format);
    }
    const file = path.join(output, archiveName + '_v1.' + format);
    await runAndWait(file);
    const extracted = path.join(run, format);
    await mkdir(extracted);
    if (format === 'zip') {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Add-Type -AssemblyName System.IO.Compression.FileSystem; ' +
        '[IO.Compression.ZipFile]::ExtractToDirectory($env:FORGE_TEST_ARCHIVE, $env:FORGE_TEST_UNPACKED)'], {
        windowsHide: true, env: { ...process.env, FORGE_TEST_ARCHIVE: file, FORGE_TEST_UNPACKED: extracted },
      });
    } else {
      const sevenZip = [process.env.ProgramW6432, process.env.ProgramFiles].filter(Boolean)
        .map(folder => path.join(folder, '7-Zip', '7z.exe')).find(existsSync);
      if (sevenZip) execFileSync(sevenZip, ['x', '-y', '-o' + extracted, '--', file], { windowsHide: true });
      else execFileSync('tar.exe', ['-xf', file, '-C', extracted], { windowsHide: true });
    }
    assert.deepEqual(await readFile(path.join(extracted, 'subfolder', noteName)), contents);
    assert.deepEqual(await readFile(path.join(extracted, 'data.opaque')), opaqueContents);
    assert.deepEqual(await readFile(path.join(extracted, 'frame.png')), await readFile(picture));
  }
  await mode.selectOption('files');
  await expect(archive).toHaveCount(0);
  await expect(container).toHaveCount(0);
  console.log('Compressor ports, modes, settings, progress, Saver and archives PASS:', formats.join(', '));
} finally {
  await app.close();
}
