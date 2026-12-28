import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = process.env.FORGE_TEST_COMPONENT_RUN || await mkdtemp(path.join(parent, 'agent-components-'));
const profile = path.join(run, 'Profile');
const source = path.join(run, 'test.py');

const project = path.join(run, 'Studio');
await writeFile(source, 'print("Direct source")');
const client = new Client({ name: 'Codex', version: '1.0.0' });
let app;
let page;
async function launch() {
  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
  } });
  page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(current => current.showInactive());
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
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 3600000 })
    .catch(error => { throw new Error(name + ' · ' + error.message); });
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
const action = action => request('space_action', { action });

const inspect = nodeId => request('inspect_node', { nodeId });

try {
  await launch();
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [
    path.join(profile, 'MCP', 'forge-mcp.mjs'), 'Codex', profile,
  ] }));
  const first = graph();
  if (!process.env.FORGE_TEST_COMPONENT_RUN) await page.getByRole('button', { name: 'Allow access', exact: true }).click();
  assert.equal((await first).canvas, 'home');
  console.log('Profile', profile);
  const ids = process.argv.length > 2 ? process.argv.slice(2) : ['openUsd', 'whisper', 'owlVit', 'sam3'];
  const status = async () => (await call('components', { operation: 'status' })).filter(row => ids.includes(row.id));
  const results = [];
  for (const component of ids) {
    if ((await status()).some(item => item.id === component && item.state === 'installed')) { results.push(component); continue; }
    console.log('Installing', component, new Date().toISOString());
    await answer(1);
    const timer = setInterval(async () => {
      const row = (await status()).find(item => item.id === component);
      console.log(component, row.state, row.received, '/', row.bytes);
    }, 25000);
    try {
      await call('components', { operation: 'install', component });
    } catch (error) {
      console.log('Install error', component, error.message);
    } finally { clearInterval(timer); }
    const row = (await status()).find(item => item.id === component);
    console.log(component, row.state, row.message);
    if (row.state === 'installed') results.push(component);
  }
  await app.close();
  await launch();
  const restarted = await status();
  for (const component of results) assert.equal(restarted.find(row => row.id === component).state, 'installed');
  console.log('After restart', results);
  if (results.length) {
    const component = results.find(id => id === 'openUsd') ?? results[0];
    await answer(1);
    await call('components', { operation: 'remove', component });
    assert.notEqual((await status()).find(row => row.id === component).state, 'installed');
    console.log('Removed', component);
    await answer(1);
    const installation = call('components', { operation: 'install', component }, true);
    await expect.poll(async () => (await status()).some(row => row.id === component && row.state === 'downloading'),
      { intervals: [30, 50, 100], timeout: 30000 }).toBe(true);
    await call('components', { operation: 'cancel', component });
    assert.match((await installation).error, /cancel/i);
    console.log('Canceled an active transfer', component);
    await answer(1);
    await call('components', { operation: 'install', component });
    assert.equal((await status()).find(row => row.id === component).state, 'installed');
    console.log('Reinstalled', component);
    const logs = await call('agent_logs');
    assert(logs.rows.some(row => row.actor === 'Agent' && row.details?.operation === 'installOpenUsd'));
  }
  assert.deepEqual(results, ids);
} finally {
  await client.close();
  await app?.close();
}
