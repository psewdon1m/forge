import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'agent-'));
const profile = path.join(run, 'Profile');
let app;
let page;
const launcher = path.join(profile, 'MCP', 'forge-mcp.mjs');
async function launch() {
  app = await _electron.launch({ executablePath: electron, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
  } });
  page = await app.firstWindow();
  const main = await app.browserWindow(page);
  await main.evaluate(window => window.showInactive());
  await main.dispose();
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1440, height: 900 });
  page.on('pageerror', error => console.error(error.message));
  await expect.poll(() => existsSync(path.join(profile, 'forge-mcp.json'))).toBe(true);
}
await launch();
const button = name => page.getByRole('button', { name, exact: true });
const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
const clients = [];
async function connect(name) {
  const client = new Client({ name, version: '1.0.0' });
  clients.push(client);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [launcher, name, profile] }));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 46);
  assert(tools.some(tool => tool.name === 'project_setup'));
  assert(!tools.some(tool => tool.name === 'git'));
  assert(!JSON.stringify(tools).includes('editTranslationTrainer'));
  return async (tool, args = {}, failure = false) => {
    const response = await client.callTool({ name: tool, arguments: args });
    const result = JSON.parse(response.content[0].text);
    assert.equal(Boolean(response.isError), failure, JSON.stringify(result));
    return result;
  };
}
async function create(name) {
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name', { exact: true }).fill(name);
  await button('Create project').click();
  await expect(button('Import files')).toBeEnabled();
}
const validate = (agent, graph, nodes, links, failure = false) => agent('validate_graph', {
  projectId: graph.projectId, revision: graph.revision, canvasId: graph.canvasId, nodes, links,
}, failure);

try {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    globalThis.prompts = [];
    dialog.showMessageBox = async (_, options) => {
      globalThis.prompts.push(options.title);
      return { response: globalThis.decline ? 0 : 1 };
    };
  }, run);
  await create('Agent workflows');
  const codex = await connect('Codex');
  const antigravity = await connect('Antigravity');
  const first = codex('get_project');
  const concurrent = codex('get_project');
  const access = () => page.getByRole('dialog', { name: 'Agent access' });
  await expect(access()).toContainText('Codex');
  await expect(access()).toContainText('Agent workflows');
  await button('Allow access').click();
  const initial = await first;
  assert.equal((await concurrent).projectId, initial.projectId);
  const projectId = initial.projectId;
  const act = (agent, plan, fail = false) => agent('apply_graph', { projectId, planId: plan.planId }, fail);
  const components = await codex('describe_nodes', { projectId });
  assert(components.nodes.some(node => node.kind === 'terminal'));
  for (const kind of ['git', 'translationTrainer', 'semanticDeidentification']) {
    assert(!components.nodes.some(node => node.kind === kind));
    await validate(codex, initial, [{ key: kind, kind }], [], true);
  }
  await codex('git', { projectId, revision: initial.revision, operation: 'read' }, true);
  const graph = await validate(codex, initial, [
    { key: 'note', kind: 'note', text: 'System architecture', x: 60, y: 90 },
    { key: 'docs', kind: 'documents', x: 390, y: 90 },
    { key: 'signal', kind: 'signalButton', x: 60, y: 350 },
    { key: 'indicator', kind: 'indicator', x: 800, y: 90 },
    { key: 'scheme', kind: 'scheme', x: 800, y: 340 },
    { key: 'pipeline', kind: 'editor', x: 1080, y: 340 },
  ], [
    { from: 'note', output: 'text', to: 'docs', input: 'files' },
    { from: 'signal', output: 'signal', to: 'docs', input: 'trigger' },
    { from: 'docs', output: 'signal', to: 'indicator', input: 'trigger' },
  ]);
  assert.equal((await codex('get_project')).revision, initial.revision);
  await act(antigravity, graph, true);
  const other = antigravity('get_project');
  await expect(access()).toContainText('Antigravity');
  await button('Allow access').click();
  await other;
  await act(antigravity, graph, true);
  const applied = act(codex, graph);
  await expect(page.locator('.agent-preview')).toBeVisible();
  await expect(page.locator('.agent-preview svg g')).toHaveCount(3);
  const saved = await applied;
  assert.equal(saved.revision, initial.revision + 1);
  await expect(card(saved.ids.note)).toContainText('System architecture');
  const updated = await codex('get_project');
  assert.equal(updated.links.length, 3);
  assert.equal(updated.nodes.length, 6);
  const external = await validate(codex, updated, [{ key: 'saver', kind: 'saver', settings: { folder: path.join(run, 'exports') } }], []);
  assert(external.planId);
  await validate(codex, updated, [{ key: 'saver', kind: 'saver', settings: { folder: '../outside' } }], [], true);
  await validate(codex, updated, [{ key: 'bad', kind: 'signalDelay', settings: { seconds: 0 } }], [], true);
  await validate(codex, updated, [], [{ from: saved.ids.note, output: 'text', to: saved.ids.signal, input: 'trigger' }], true);
  await validate(codex, updated, [{ key: 'new', kind: 'signalButton' }],
    [{ from: 'new', output: 'signal', to: saved.ids.docs, input: 'trigger' }], true);
  assert.equal((await codex('get_project')).revision, saved.revision);
  const logs = () => page.evaluate(async () => (await window.forge.project.logsPage({ before: null, query: 'component:agents' })).value.rows);
  await expect.poll(async () => (await logs()).filter(row => row.details?.operation === 'agentSpace').length).toBe(1);
  assert(!JSON.stringify(await logs()).includes('System architecture'));
  const runWorkflow = () => codex('run_workflow', { projectId, revision: saved.revision, nodeId: saved.ids.signal });
  await app.evaluate(() => { globalThis.decline = true; });
  await codex('run_workflow', { projectId, revision: saved.revision, nodeId: saved.ids.signal }, true);
  await app.evaluate(() => { globalThis.decline = false; });
  const workflow = await runWorkflow();
  assert.equal(workflow.failed, 0, JSON.stringify(workflow));
  assert(workflow.pulse);
  await expect(card(saved.ids.docs)).toContainText('1 output file');
  console.log('Space + workflow passed');
  await openSpaceNode(page, card(saved.ids.scheme));
  await expect(page.getByLabel('Schematic canvas', { exact: true })).toBeVisible({ timeout: 15000 });
  const schematic = await codex('get_project');
  assert.equal(schematic.canvas, 'schematic');
  assert.equal(schematic.spaceNotes[0].text, 'System architecture');
  const shapes = [{ key: 'a', kind: 'rectangle', text: 'Producer', x: 100, y: 150 },
    { key: 'b', kind: 'diamond', text: 'Consumer', x: 500, y: 150 }];
  const arrows = [{ from: 'a', to: 'b', label: 'Events' }];
  const draft = await validate(codex, schematic, shapes, arrows);
  const interrupted = act(codex, draft, true);
  await expect(page.locator('.agent-preview')).toBeVisible();
  assert.equal((await codex('cancel_graph', { projectId, planId: draft.planId })).canceled, true);
  await interrupted;
  assert.equal((await codex('get_project')).revision, schematic.revision);
  const plan = await validate(codex, schematic, shapes, arrows);
  const result = await act(codex, plan);
  assert.equal(result.revision, schematic.revision + 1);
  await expect(card(result.ids.a)).toBeVisible();
  assert.equal((await codex('get_project')).links.length, 1);
  await page.getByLabel('Schematic canvas', { exact: true }).focus();
  await page.keyboard.press('Control+z');
  await expect(card(result.ids.a)).toHaveCount(0);
  assert.equal((await codex('get_project')).nodes.length, 0);
  console.log('Schematic cancel + undo passed');
  await button('Back').click();
  await openSpaceNode(page, card(saved.ids.pipeline));
  await expect(page.getByLabel('Pipeline canvas', { exact: true })).toBeVisible();
  const pipeline = await antigravity('get_project');
  assert.equal(pipeline.canvas, 'pipeline');
  const input = pipeline.nodes.find(node => node.kind === 'import');
  const pipelinePlan = await validate(antigravity, pipeline, [{ key: 'viewer', kind: 'view', x: 220, y: 290 }],
    [{ from: input.id, to: 'viewer', output: 'image', input: 'image' }]);
  const newGraph = await act(antigravity, pipelinePlan);
  await expect(card(newGraph.ids.viewer)).toBeVisible();
  assert.equal((await antigravity('get_project')).links.length, 2);
  await button('Back').click();
  const before = await codex('get_project');
  const stale = await validate(codex, before, [{ key: 'temp', kind: 'note', text: 'Temporary' }], []);
  await chromeCommand(page, 'New node', 'Gallery');
  await expect(button('Resize Gallery')).toBeVisible();
  await expect.poll(async () => (await codex('get_project')).revision).toBeGreaterThan(before.revision);
  await act(codex, stale, true);
  await create('Second project');
  await codex('describe_nodes', { projectId }, true);
  await expect(page.getByRole('heading', { name: 'Second project', exact: true })).toBeVisible();
  await expect(button('New node')).toBeEnabled();
  const next = await codex('get_project');
  assert.notEqual(next.projectId, projectId);
  const settings = await validate(codex, next, [
    { key: 'delay', kind: 'signalDelay', settings: { seconds: 12 } },
    { key: 'note', kind: 'note', text: 'Draft' },
  ], []);
  const inserted = await codex('apply_graph', { projectId: next.projectId, planId: settings.planId });
  const graphWithDelay = await codex('get_project');
  assert.equal(graphWithDelay.nodes.find(node => node.id === inserted.ids.delay).settings.seconds, 12);
  await codex('space_action', { projectId: next.projectId, revision: graphWithDelay.revision,
    action: { kind: 'editWorkflow', id: inserted.ids.delay, config: { seconds: 3 } } });
  const revisedDelay = await codex('get_project');
  assert.equal(revisedDelay.nodes.find(node => node.id === inserted.ids.delay).settings.seconds, 3);
  const edit = await validate(codex, revisedDelay, [{ id: inserted.ids.note, text: 'Updated' }], []);
  await codex('apply_graph', { projectId: next.projectId, planId: edit.planId });
  await expect(card(inserted.ids.note)).toContainText('Updated');
  await app.close();
  const previous = await readFile(launcher, 'utf8');
  await writeFile(launcher, '// Previous release\n' + previous);
  await launch();
  await expect.poll(() => readFile(launcher, 'utf8'), { timeout: 15000 }).toBe(previous);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, path.join(run, 'Second project'));
  await chromeCommand(page, 'File', 'Open Project…');
  await expect(button('New node')).toBeEnabled();
  assert.equal((await codex('get_project')).projectId, next.projectId);
  const restarted = await connect('Antigravity');
  assert.equal((await restarted('get_project')).projectId, next.projectId);
  await expect(access()).toHaveCount(0);
  await button('Disconnect').click();
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'MCP', 'access.json'), 'utf8')), {});
  await restarted('describe_nodes', { projectId: next.projectId }, true);
  await codex('describe_nodes', { projectId: next.projectId }, true);
  const denied = codex('get_project', {}, true);
  await expect(access()).toContainText('Codex');
  await page.keyboard.press('Escape');
  await denied;
  await expect(access()).toHaveCount(0);
  console.log('PASS: stdio, access, graph, workflow, cancellation, undo, stale revision, project switching and revocation.');
} finally {
  await Promise.all(clients.map(client => client.close()));
  await app.close();
}
