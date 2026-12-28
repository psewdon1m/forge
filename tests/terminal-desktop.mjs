import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'terminal-'));
const original = path.join(run, 'source.py');
const content = "print('direct', 17)";
await writeFile(original, content);
const launch = () => _electron.launch({ executablePath: electron, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
let app = await launch();
let page = await app.firstWindow();
page.setDefaultTimeout(15_000);
await page.setViewportSize({ width: 1440, height: 900 });
const button = name => page.getByRole('button', { name, exact: true });
const call = async (method, input) => {
  const reply = await page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
};
const view = () => call('view', { renderEditorOutputs: false });
const choose = files => app.evaluate(({ dialog }, paths) => {
  dialog.showOpenDialog = async (_, options) => {
    const selected = paths[options.title] ?? paths.default;
    return { canceled: !selected, filePaths: selected ? [selected] : [] };
  };
}, files);
const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
const add = async (kind, x, payload = {}) => {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label: kind, position: { x, y: 100 },
    content: { kind: 'portal', typeId: 'forge.' + kind, plainId: randomUUID(), schemaVersion: 1, payload: JSON.stringify(payload) } } });
  return id;
};
const apply = async change => {
  const current = await view();
  return call('apply', { projectId: current.space.projectId, operationId: randomUUID(), baseRevision: current.revision, change });
};
const connect = (from, port, to, input) => apply({ kind: 'connect', id: randomUUID(),
  source: { nodeId: from, portId: port }, target: { nodeId: to, portId: input } });

try {
  await choose({ default: run });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill('Python runs');
  await button('Create project').click();
  await expect(button('Import files')).toBeEnabled();
  const projectId = (await view()).space.projectId;
  await choose({ default: original });
  const imported = await call('importAssets', { projectId, baseRevision: (await view()).revision, operationId: randomUUID(),
    position: { x: 40, y: 100 } });
  const asset = imported.items[0];
  assert(asset.asset, JSON.stringify(asset));
  assert.equal(asset.asset.format, 'py');
  const target = await add('terminal', 690);
  const signal = await add('signal-button', 380);
  const receiver = await add('indicator', 1010);
  await connect(asset.nodeId, 'file', target, 'files');
  await connect(signal, 'signal', target, 'trigger');
  await connect(target, 'signal', receiver, 'trigger');
  await app.evaluate(({ dialog }) => {
    globalThis.approvals = [];
    dialog.showMessageBox = async (_, options) => {
      assertTerminal(options);
      globalThis.approvals.push(options.detail);
      return { response: globalThis.refuse ? 0 : 1 };
    };
    function assertTerminal(options) {
      if (options.title !== 'Terminal') throw new Error('Unexpected prompt: ' + options.title);
    }
  });
  await page.evaluate(() => {
    window.deliveries = [];
    window.forge.project.onWorkflow(event => {
      if (event.signalDelivery) window.deliveries.push(event.signalDelivery.sourceId);
    });
  });
  const runScript = () => call('runWorkflow', { projectId, nodeId: signal });
  const deliveries = () => page.evaluate(id => window.deliveries.filter(source => source === id).length, target);
  const refresh = async () => {
    await chromeCommand(page, 'File', 'Revert to Saved Project…');
    await button('Fit all').click();
  };
  await refresh();
  const preview = card(target).locator('.terminal-preview');
  await expect(preview).toContainText('Waiting for Signal');
  assert.equal(await app.evaluate(() => globalThis.approvals.length), 0);
  await app.evaluate(() => { globalThis.refuse = true; });
  assert.equal((await runScript()).failed, 1);
  assert.equal(await deliveries(), 0);
  await app.evaluate(() => { globalThis.refuse = false; });
  const direct = await runScript();
  assert.equal(direct.failed, 0, await preview.innerText());
  await expect(preview).toContainText('direct 17');
  assert.equal(await deliveries(), 1);
  await openSpaceNode(page, card(target));
  await expect(page.locator('.terminal-console:not(.terminal-preview)')).toContainText('exit 0');
  await button('Back').click();
  const editor = await add('simple-editor', 45);
  await connect(asset.nodeId, 'file', editor, 'files');
  await connect(editor, 'files', target, 'files');
  await refresh();
  const save = async text => {
    await openSpaceNode(page, card(editor));
    const code = page.locator('.cm-content');
    await expect(code).toBeVisible();
    await code.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText(text);
    await expect(page.locator('.cm-lineNumbers')).toContainText('2');
    await page.keyboard.press('Control+s');
    await expect(page.locator('.python-editor footer')).toContainText('Files ready');
    await button('Back').click();
  };
  await save('print("edited")\nprint(42)');
  await refresh();
  assert.equal((await runScript()).failed, 0);
  await expect(preview).toContainText('edited');
  assert.equal(await deliveries(), 2);
  assert.equal(await readFile(original, 'utf8'), content);
  await save('print("private-log-marker")\nraise ValueError("bad input")');
  assert.equal((await runScript()).failed, 1);
  await expect(preview).toContainText('ValueError: bad input');
  assert.equal(await deliveries(), 2);
  await save('import time\nprint("waiting")\ntime.sleep(30)');
  const running = runScript();
  await expect(preview).toContainText('waiting');
  await preview.getByRole('button', { name: 'Stop' }).click();
  assert.equal((await running).failed, 1);
  await expect(preview).toContainText('Stopped');
  assert.equal(await deliveries(), 2);
  assert.equal(await app.evaluate(() => globalThis.approvals.length), 5);
  const logs = () => call('logsPage', { before: null, query: 'component:terminal' });
  await expect.poll(async () => (await logs()).rows.length).toBe(5);
  const entries = (await logs()).rows;
  assert.deepEqual(entries.map(row => row.outcome), ['canceled', 'error', 'success', 'success', 'canceled']);
  assert.equal(entries[1].error?.code, 'TERMINAL_EXIT');
  assert(entries.every(row => row.details.durationMs >= 0));
  assert(!JSON.stringify(entries).includes('private-log-marker'));
  const historyDir = path.join(run, 'Python runs', '.history');
  const history = await Promise.all((await readdir(historyDir)).map(name => readFile(path.join(historyDir, name), 'utf8')));
  assert(!history.join('').includes('private-log-marker'));
  assert(history.some(entry => entry.includes('Stopped')));
  assert(history.some(entry => entry.includes('Execution declined')));
  await save('import time\nprint("queued")\ntime.sleep(0.5)');
  const first = runScript();
  await expect(preview).toContainText('queued');
  const second = runScript();
  assert.equal((await first).failed, 0);
  assert.equal((await second).failed, 0);
  assert.equal(await deliveries(), 4);
  assert.equal(await app.evaluate(() => globalThis.approvals.length), 6);
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await choose({ default: path.join(run, 'Python runs') });
  await button('Open project').click();
  await expect(page.getByRole('heading', { name: 'Python runs', exact: true })).toBeVisible();
  await app.evaluate(({ dialog }) => {
    globalThis.approvals = [];
    dialog.showMessageBox = async (_, options) => {
      globalThis.approvals.push(options.title);
      return { response: 1 };
    };
  });
  await button('Fit all').click();
  await expect(card(target).locator('.terminal-preview')).toContainText('Waiting for Signal');
  assert.equal((await runScript()).failed, 0);
  await expect(card(target).locator('.terminal-preview')).toContainText('queued');
  assert.deepEqual(await app.evaluate(() => globalThis.approvals), ['Terminal']);
  console.log('Terminal: direct, Editor, refusal, traceback, Stop, queued signals, logs, history and restart passed.');
} finally {
  await app.close();
}
