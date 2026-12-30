import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { chromeCommand, openSettings } from './chrome-command.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'agent-permissions-'));
const profile = path.join(run, 'Profile');
const source = path.join(run, 'test.py');
const project = path.join(run, 'Studio');
const marker = path.join(project, 'finished.txt');
await writeFile(source, `import time, pathlib
print("Running", flush=True)
time.sleep(30)
pathlib.Path("finished.txt").write_text("Finished")`);
const client = new Client({ name: 'Codex', version: '1.0.0' });
let app;
let page;
async function launch() {
  app = await _electron.launch({ executablePath: electron,
    args: [root, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
  } });
  page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(current => {
    current.webContents.setBackgroundThrottling(false);
    current.showInactive();
  });
  await window.dispose();
  await expect.poll(() => existsSync(path.join(profile, 'forge-mcp.json'))).toBe(true);
  await expect(page.getByRole('button', { name: 'File', exact: true })).toBeVisible();
  await app.evaluate(({ dialog }) => {
    globalThis.answers = [];
    globalThis.prompts = [];
    dialog.showMessageBox = async (_, options) => {
      globalThis.prompts.push(options);
      const response = globalThis.answers.shift() ?? 0;
      return { response };
    };
  });
}
const answer = response => app.evaluate((_, value) => { globalThis.answers.push(value); }, response);
const call = async (name, args = {}, error = false) => {
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 90000 });
  const result = JSON.parse(reply.content[0].text);
  assert.equal(Boolean(reply.isError), error, JSON.stringify(result));
  return result;
};
const graph = () => call('get_project');
async function request(name, args, error = false) {
  const { projectId, revision } = await graph();
  return call(name, { projectId, revision, ...args }, error);
}
async function plan(nodes, links = []) {
  const { projectId, revision, canvasId } = await graph();
  const { planId } = await call('validate_graph', { projectId, revision, canvasId, nodes, links });
  return (await call('apply_graph', { projectId, planId })).ids;
}
const link = (from, output, to, input) => ({ from, output, to, input });
const execute = (nodeId, denied = false) => request('run_workflow', { nodeId }, denied);

try {
  await launch();
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [
    path.join(profile, 'MCP', 'forge-mcp.mjs'), 'Codex', profile,
  ] }));
  const first = graph();
  await page.getByRole('button', { name: 'Allow access', exact: true }).click();
  assert.equal((await first).canvas, 'home');
  const { projectId } = await call('create_project', { parent: run, title: 'Studio' });
  const second = new Client({ name: 'Antigravity', version: '1.0.0' });
  await second.connect(new StdioClientTransport({ command: process.execPath, args: [
    path.join(profile, 'MCP', 'forge-mcp.mjs'), 'Antigravity', profile,
  ] }));
  const other = async (name, args = {}, fail = false) => {
    const reply = await second.callTool({ name, arguments: args });
    const data = JSON.parse(reply.content[0].text);
    assert.equal(Boolean(reply.isError), fail, JSON.stringify(data));
    return data;
  };
  try {
    const button = name => page.getByRole('button', { name, exact: true });
    const access = page.getByRole('dialog', { name: 'Agent access' });
    const denied = other('get_project', {}, true);
    await expect(access).toContainText('Antigravity');
    await button('Deny').click();
    await denied;
    console.log('Denied access');
    await other('list_projects', {}, true);
    const grant = other('get_project');
    await button('Allow access').click();
    assert.equal((await grant).projectId, projectId);
    await answer(1);
    const imported = await request('import_files', { paths: [source] });
    const ids = await plan([{ key: 'run', kind: 'signalButton' }, { key: 'shell', kind: 'terminal' }],
      [link(imported.items[0].nodeId, 'file', 'shell', 'files'), link('run', 'signal', 'shell', 'trigger')]);
    console.log('Ready to run');
    await answer(2);
    const started = execute(ids.run, true).then(result => ({ result }), error => ({ error }));
    const previewText = page.locator('.react-flow__node[data-id="' + ids.shell + '"] .terminal-preview');
    await expect(previewText.locator('footer')).toHaveAttribute('data-state', 'running', { timeout: 15000 });
    await expect(previewText.locator('pre')).toContainText('Running', { timeout: 15000 });
    console.log('Terminal started');
    await other('stop_terminal', { projectId, nodeId: ids.shell }, true);
    await chromeCommand(page, 'File', 'Agents');
    const codex = page.locator('.agent-grants article').filter({ hasText: 'Codex' });
    const antigravity = page.locator('.agent-grants article').filter({ hasText: 'Antigravity' });
    await expect(codex).toContainText('Allowed for profile');
    await expect(antigravity).toContainText('Ask each time');
    await codex.getByRole('button', { name: 'Reset workflow permission' }).hover();
    await expect(page.getByRole('tooltip')).toContainText('Project access stays enabled');
    await codex.getByRole('button', { name: 'Reset workflow permission' }).click();
    const outcome = await started;
    if (outcome.error) throw outcome.error;
    await expect(codex).toContainText('Ask each time');
    await button('Back').click();
    await expect(previewText).toContainText('Stopped', { timeout: 4500 });
    assert.equal(existsSync(marker), false);
    console.log('PASS: active workflow stopped on reset');
    await execute(ids.run, true);
    await answer(1);
    const once = execute(ids.run, true).then(result => ({ result }), error => ({ error }));
    await expect(previewText.locator('footer')).toHaveAttribute('data-state', 'running', { timeout: 15000 });
    await expect(previewText.locator('pre')).toContainText('Running', { timeout: 15000 });
    await openSettings(page, 'Workspace');
    await button('Manage agents').click();
    await expect(codex).toContainText('Workflow in progress');
    await expect(codex).toContainText('Local checks and saved reports');
    await codex.getByRole('button', { name: 'Cancel workflow' }).click();
    const canceled = await once;
    if (canceled.error) throw canceled.error;
    await expect(codex).toContainText('Ask each time');
    await expect(codex).not.toContainText('Workflow in progress');
    await button('Back').click();
    await button('Back').click();
    await expect(previewText).toContainText('Stopped', { timeout: 4500 });
    await execute(ids.run, true);
    await chromeCommand(page, 'File', 'Agents');
    await codex.getByRole('button', { name: 'Revoke access' }).click();
    await expect(codex).toContainText('Not granted');
    await expect(antigravity).toContainText('Allowed');
    await call('list_projects', {}, true);
    assert((await other('list_projects')).projects.some(item => item.id === projectId));
    await button('Back').click();
    // The desktop only presents access requests while its window is visible.
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(w => !w.getParentWindow()).showInactive());
    const canceledRequest = new AbortController();
    const abandoned = client.callTool({ name: 'get_project', arguments: {} }, undefined, { signal: canceledRequest.signal });
    await expect(access).toContainText('Codex');
    canceledRequest.abort();
    await assert.rejects(abandoned);
    await expect(access).toHaveCount(0);
    await call('list_projects', {}, true);
    console.log('Requesting access again after revoke');
    const renewed = call('get_project');
    await button('Allow access').click();
    await renewed;
    const draft = await request('validate_graph', { canvasId: 'space', nodes: [{ key: 'temp', kind: 'note', text: 'Must not commit' }] });
    const preview = call('apply_graph', { projectId, planId: draft.planId }, true);
    await expect(page.locator('.agent-preview')).toBeVisible();
    // Keyboard activation alone would miss a preview canvas covering the controls.
    for (const label of ['Stop', 'Disconnect']) {
      const control = page.locator('.agent-status').getByRole('button', { name: label, exact: true });
      assert(await control.evaluate(element => {
        const box = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), label + ' must receive mouse input during preview');
    }
    await button('Disconnect').click();
    await preview;
    await expect(page.locator('.agent-preview')).toHaveCount(0);
    await other('list_projects', {}, true);
    await call('list_projects', {}, true);
    assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'MCP', 'access.json'), 'utf8')), {});
    await app.close();
    await launch();
    await other('list_projects', {}, true);
    await call('list_projects', {}, true);
    console.log('Requesting access after restart');
    const fresh = call('get_project');
    await button('Allow access').click();
    await fresh;
    await call('open_project', { directory: project });
    assert(!(await graph()).nodes.some(item => item.text === 'Must not commit'));
    assert(!existsSync(marker));
    await chromeCommand(page, 'File', 'Agents');
    await button('Documentation').click();
    await expect(page.getByText(/Reset workflow permission cancels/)).toBeVisible();
    await button('Back').click();
    await button('Logs').click();
    await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:agents');
    await expect(page.getByRole('row').filter({ hasText: 'Codex · Revoke access' })).toHaveCount(2);
    await expect(page.getByRole('row').filter({ hasText: 'Antigravity · Project access' }).filter({ hasText: 'Denied' })).toHaveCount(1);
    await button('Back').click();
    await button('Back').click();
    const audit = (await call('agent_logs')).rows;
    for (const op of ['agentCodexAccess', 'agentAntigravityAccess', 'agentCodexWorkflowProfile', 'agentCodexWorkflowOnce', 'agentCodexResetWorkflow', 'agentCodexRevoke', 'agentAntigravityRevoke']) {
      assert(audit.some(row => row.details?.operation === op && row.component === 'Agents' && row.actor === 'local OS user'), op);
    }
    assert(audit.some(row => row.details?.operation === 'agentAntigravityAccess' && row.outcome === 'denied'));
    assert(audit.some(row => row.details?.operation === 'agentCodexWorkflow' && row.outcome === 'denied'));
    assert(!JSON.stringify(audit).includes('finished.txt'));
    console.log('PASS: per-client revoke, session isolation, cancellation and restart');
  } finally { await second.close(); }
} finally {
  await client.close();
  await app?.close();
}
