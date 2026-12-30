import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { installPath } from '../apps/desktop/ai-runtime.mjs';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'ai-space-'));
console.log(run);
const app = await _electron.launch({
  executablePath: electron,
  args: [
    root,
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
  ],
  env: { ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'profile') },
});
let page;
try {
  page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  const main = await app.browserWindow(page);
  await main.evaluate((window) => window.showInactive());
  await main.dispose();
  await page.setViewportSize({ width: 1440, height: 900 });
  const capture = async (name) => {
    await page.waitForTimeout(800);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))));
    await writeFile(
      path.join(run, name),
      Buffer.from(
        await app.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow());
          const frame = await window.webContents.capturePage();
          if (frame.isEmpty()) throw Error('Empty frame');
          return frame.toPNG().toString('base64');
        }),
        'base64'
      )
    );
  };
  page.on('pageerror', (e) => console.log('Renderer error', e.message));
  await app.evaluate(({ BrowserWindow, dialog }, folder) => {
    BrowserWindow.getAllWindows()
      .find((w) => !w.getParentWindow())
      .webContents.setBackgroundThrottling(false);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, run);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('AI Acceptance');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();
  const card = (name) => page.getByRole('article', { name, exact: true });
  for (const name of ['Development', 'RAG', 'Project Settings', 'Project Settings', 'Agent', 'Research']) {
    await chromeCommand(page, 'New node', name);
    await expect(card(name)).toHaveCount(1);
    console.log(name, 'present');
    if (['Development', 'RAG', 'Project Settings'].includes(name)) {
      await card(name).locator('.card-head').dblclick();
      await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();
    }
  }
  const api = (method, input) =>
    page.evaluate(
      async ({ method, input }) => {
        const reply = await window.forge.project[method](input);
        if (!reply?.ok) throw Error(JSON.stringify(reply?.error));
        return reply.value;
      },
      { method, input }
    );
  const view = await api('view');
  const id = (name) => view.space.nodes.find((x) => x.label === name).id;
  const projectId = view.space.projectId;
  const ai = (name, op, args = {}) => api('ai', { projectId, id: id(name), op, ...args });
  const apply = async (change) =>
    api('apply', { projectId, baseRevision: (await api('view')).revision, operationId: randomUUID(), change });
  const connect = (src, from, dst, to) =>
    apply({
      kind: 'connect',
      id: randomUUID(),
      source: { nodeId: src, portId: from },
      target: { nodeId: dst, portId: to },
    });
  const note = randomUUID(),
    signal = randomUUID();
  await apply({
    kind: 'add',
    node: {
      id: note,
      label: 'Reference',
      position: { x: 600, y: 300 },
      content: { kind: 'note', text: 'Orion ZX-418 weighs 14 kg.' },
    },
  });
  await apply({
    kind: 'add',
    node: {
      id: signal,
      label: 'Trigger',
      position: { x: 600, y: 550 },
      content: {
        kind: 'portal',
        plainId: randomUUID(),
        schemaVersion: 1,
        typeId: 'forge.signal-button',
        payload: '{"config":{"mode":"manual"}}',
      },
    },
  });
  await connect(note, 'text', id('Development'), 'sources');
  await connect(id('Development'), 'data', id('RAG'), 'data');
  for (const name of ['Research', 'Agent']) await connect(id('RAG'), 'context', id(name), 'context');
  await ai('Development', 'add', { kind: 'text', value: 'Orion ZX-418 is weather resistant.' });
  await expect.poll(async () => (await ai('RAG', 'state')).items.length, { timeout: 20000 }).toBe(2);
  console.log('Linked note, direct text and two Context recipients');
  await expect.poll(async () => (await ai('Development', 'state')).busy).toBe(false);
  await ai('Development', 'config', { value: { mode: 'Snapshot' } });
  await connect(signal, 'signal', id('Development'), 'trigger');
  const rev = (await ai('Development', 'state')).revision;
  for (let i = 1; i <= 2; i++) {
    const run = await api('runWorkflow', { projectId, nodeId: signal });
    assert.equal(run.failed, 0, JSON.stringify(run).slice(-300));
    assert.equal((await ai('Development', 'state')).revision, rev + i);
  }
  console.log('Two signal snapshots');
  await page.reload();
  await page.getByRole('button', { name: 'AI Acceptance', exact: true }).click();
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.waitForTimeout(650);
  await expect(card('Development')).toContainText('2 sources');
  await expect(card('RAG')).toContainText('2 sources');
  await capture('space.png');
  await card('Research').locator('.card-head').dblclick();
  await page.getByRole('button', { name: 'Start a conversation' }).click();
  await page.getByLabel('Research mode').hover();
  await expect(page.getByRole('tooltip')).toContainText('Evidence Only extracts passages');
  await page.getByLabel('Research mode').selectOption({ label: 'Evidence Only' });
  await page.getByLabel('Message', { exact: true }).fill('ZX-418');
  await page.getByLabel('Message', { exact: true }).press('Enter');
  await expect(page.locator('.ai-answer')).toContainText('14 kg', { timeout: 30000 });
  await capture('answer.png');
  console.log('Research response OK');
  await page.getByRole('button', { name: 'Save as finding' }).click();
  await page.getByRole('button', { name: 'Save finding', exact: true }).click();
  await expect(page.getByText('Observation · v1')).toBeVisible();
  await page.getByRole('heading', { name: 'ZX-418' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();
  await card('Agent').locator('.card-head').dblclick();
  await page.getByRole('button', { name: 'Start a conversation' }).click();
  await expect(page.getByLabel('Agent access', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Project files', exact: true })).toBeVisible();
  await expect(page.locator('.ai-answer')).toHaveCount(0);
  await expect(page.getByLabel('Context budget')).toBeVisible();
  const mcp = page.getByLabel('Forge MCP', { exact: true });
  await page.mouse.move(0, 0);
  await mcp.hover();
  await expect(page.getByRole('tooltip')).toContainText('project access in Agents');
  await mcp.click();
  await expect(mcp).toBeChecked();
  await expect(page.locator('.ai-grant-status')).toContainText('Local · MCP · Ask on first request');
  await capture('agent.png');
  await page.getByLabel('Message', { exact: true }).fill('Unsent draft');
  await page.locator('.ai-shortcuts').getByText('MCP access').click();
  await expect(page.locator('.agent-grants article')).toHaveCount(3);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Unsent draft');
  await page.locator('.ai-empty h2').click();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();
  for (const name of ['Eco', 'Performance', 'Custom', 'Balanced']) {
    const button = card('Project Settings').getByRole('button', { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }
  console.log('A01 A13 A17 A21 separate Plain, saved finding, context and profiles OK');
  const logs = async (query) => (await api('logsPage', { before: null, query })).rows;
  const events = await logs('component:ai workspace');
  const operations = events.map((row) => row.details?.operation);
  for (const operation of [
    'aiLive',
    'aiIndex',
    'aiSource',
    'aiDevelopment',
    'aiExtract',
    'aiFinding',
    'aiAccess',
    'aiProject',
  ])
    assert(operations.includes(operation), operation + ' missing in ' + JSON.stringify(operations));
  assert((await logs('component:research')).some((row) => row.details?.operation === 'aiExtract'));
  const folder = path.join(run, 'AI Acceptance', '.history');
  const entries = (await readdir(folder)).filter((name) => /_(ai|development)_/.test(name));
  const lines = await Promise.all(entries.map((name) => readFile(path.join(folder, name), 'utf8')));
  assert.equal(lines.filter((x) => x.includes('Development · Snapshot')).length, 2);
  for (const line of lines)
    assert(
      events.some((e) => line.includes(e.correlationId)),
      line
    );
  assert.doesNotMatch(JSON.stringify([events, lines]), /ZX-418|Orion|weather resistant|14 kg/);
  console.log('AI logs, Research filter, hover help, Snapshot history, matching IDs and content redaction OK');
  if (process.argv.includes('--load')) {
    const fixture = path.join(run, 'fixture');
    execFileSync(path.join(installPath, 'Scripts/python.exe'), ['tests/ai-fixtures.py', fixture], {
      windowsHide: true,
    });
    const change = (action) => api('ai', { op: 'connections', client: 'Local', action });
    const status = await change('start');
    assert.ok(status.running, status.clients[2].status);
    try {
      const model = status.clients[2].models[0].id;
      const chat = await ai('Research', 'new');
      await ai('Research', 'chat', { chat, value: { mode: 'Grounded', provider: 'Local', model, window: 8192 } });
      await ai('Development', 'config', { value: { mode: 'Live' } });
      await app.evaluate(
        ({ dialog }, files) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
        },
        ['scene.avi', 'scan.pdf', 'table.docx', 'a.png', 'tone.wav'].map((name) => path.join(fixture, name))
      );
      await page.evaluate(() => {
        const probe = (window.probe = { ticks: [], frames: [], now: performance.now(), last: performance.now() });
        probe.timer = setInterval(() => {
          const now = performance.now();
          probe.ticks.push(now - probe.now);
          probe.now = now;
        }, 20);
        const frame = (now) => {
          if (window.probe) {
            probe.frames.push(now - probe.last);
            probe.last = now;
            requestAnimationFrame(frame);
          }
        };
        requestAnimationFrame(frame);
      });
      const start = Date.now();
      const response = ai('Research', 'ask', {
        chat,
        question: 'What is the weight of Orion ZX-418? Give its value, unit and cite the relevant note.',
      });
      const operations = new Set();
      const ingestion = (async () => {
        await ai('Development', 'pick');
        await expect
          .poll(
            async () => {
              const d = await ai('Development', 'state');
              const r = await ai('RAG', 'state');
              if (d.progress) operations.add(d.progress);
              if (r.progress) operations.add(r.progress);
              return !r.busy && r.items.length;
            },
            { timeout: 100000, intervals: [150, 250, 400] }
          )
          .toBe(7);
      })();
      await Promise.all([response, ingestion]);
      const stamps = await page.evaluate(() => {
        const probe = window.probe;
        clearInterval(probe.timer);
        delete window.probe;
        return [probe.ticks, probe.frames].map((values) => {
          const sorted = values.sort((a, b) => a - b);
          return { count: sorted.length, p99: sorted[Math.floor(sorted.length * 0.99)], max: sorted.at(-1) };
        });
      });
      const turn = (await ai('Research', 'state', { chat })).turns.at(-1);
      console.log(
        'A22 Electron',
        JSON.stringify({
          ms: Date.now() - start,
          first: turn.first,
          elapsed: turn.elapsed,
          timer20: stamps[0],
          frames: stamps[1],
          operations: [...operations],
          storage: await ai('Project Settings', 'storage'),
        })
      );
      assert.ok(stamps[0].count > 10);
      assert.match(turn.answer, /14/);
    } finally {
      await change('stop');
    }
  }
} catch (e) {
  if (page) {
    await page.screenshot({ path: path.join(run, 'error.png') }).catch(() => {});
    console.log((await page.locator('body').innerText()).slice(-700));
  }
  throw e;
} finally {
  await app.close();
}
