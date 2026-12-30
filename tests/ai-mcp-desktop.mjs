import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../apps/desktop/ai-workspace.mjs';
import { AgentActions, Connections } from '../apps/desktop/ai-connectors.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'agent-'));
const profile = path.join(run, 'Profile');
let app;
let page;
const launcher = path.join(profile, 'MCP', 'forge-mcp.mjs');
async function launch() {
  app = await _electron.launch({
    executablePath: electron,
    args: [root],
    env: {
      ...process.env,
      FORGE_QUALIFICATION: '1',
      FORGE_QUALIFICATION_DATA: profile,
    },
  });
  page = await app.firstWindow();
  const main = await app.browserWindow(page);
  await main.evaluate((window) => window.showInactive());
  await main.dispose();
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1440, height: 900 });
  page.on('pageerror', (error) => console.error(error.message));
  await expect.poll(() => existsSync(path.join(profile, 'forge-mcp.json'))).toBe(true);
}
await launch();
const button = (name) => page.getByRole('button', { name, exact: true });
const card = (id) => page.locator('.react-flow__node[data-id="' + id + '"]');
const clients = [];
async function connect(name) {
  if (process.argv.includes('--actions')) {
    const actions = new AgentActions(
      run,
      { provider: name, mcp: true },
      { profile },
      async () => true,
      new AbortController().signal
    );
    clients.push(actions);
    console.log('A20 using AgentActions with native Forge MCP');
    return async (tool, args = {}, failure = false) => {
      const response = await actions.request({ action: 'mcp', name: tool, arguments: args });
      assert.equal(response.isError, failure, response.result?.slice(0, 300));
      return JSON.parse(response.result);
    };
  }
  const client = new Client({ name, version: '1.0.0' });
  clients.push(client);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [launcher, name, profile] }));
  assert.equal((await client.listTools()).tools.length, 45);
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
const validate = (agent, graph, nodes, links, failure = false) =>
  agent(
    'validate_graph',
    {
      projectId: graph.projectId,
      revision: graph.revision,
      canvasId: graph.canvasId,
      nodes,
      links,
    },
    failure
  );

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
  const client = await connect('Local');
  const first = client('get_project');
  await expect(page.getByRole('dialog', { name: 'Agent access' })).toContainText('Local');
  await button('Allow access').click();
  const initial = await first;
  const { projectId } = initial;
  const info = await client('describe_nodes', { projectId });
  for (const k of ['development', 'rag', 'study', 'agent', 'projectSettings'])
    assert.ok(
      info.nodes.some((n) => n.kind === k),
      k
    );
  const nodes = ['sources', 'gallery', 'development', 'rag', 'study', 'dataset'].map((kind, i) => ({
    key: kind,
    kind,
    x: 50 + i * 400,
    y: 100,
  }));
  const links = [
    ['sources', 'links', 'development', 'sources'],
    ['gallery', 'images', 'development', 'sources'],
    ['development', 'data', 'rag', 'data'],
    ['rag', 'context', 'study', 'context'],
    ['dataset', 'rows', 'rag', 'data'],
  ].map(([from, output, to, input]) => ({ from, output, to, input }));
  let proposed = { nodes, links };
  if (process.argv.includes('--model')) {
    const workspace = path.join(run, 'planning');
    await mkdir(workspace);
    const connection = new Connections(path.join(run, 'local-profile'));
    const w = new Workspace(
      workspace,
      'planner',
      async () => ({ space: { nodes: [{ id: 'agent', content: { typeId: 'forge.agent' } }], links: [] } }),
      connection
    );
    try {
      const local = (await connection.change({ client: 'Local', action: 'start' })).clients[2];
      const model = local.models[0]?.id;
      assert.ok(model, local.status);
      const selected = info.nodes.filter((n) => nodes.some((x) => x.kind === n.kind));
      console.log('Planner', model, 'MCP descriptors', JSON.stringify(selected).slice(0, 700));
      const chat = w.createChat('agent', 'Plan', {
        provider: 'Local',
        model,
        reserve: 2100,
        window: 32768,
        reasoning: 'none',
      });
      const question = [
        'Составь план графа исследования камер в Forge. На пустой канве нужны Sources и Gallery как источники ссылок и изображений для Development. Выход Development с подготовленными материалами и только строки Dataset должны попасть в один RAG, а контекст из RAG в Research. Шесть нод и пять связей. Не вызывай инструменты, только верни план.',
        'Верни только JSON по схеме {"nodes":[{"kind":"...","key":"...","x":0,"y":0}],"links":[{"from":"key","output":"port id","to":"key","input":"port id"}]}. Для key используй тот же идентификатор, что для kind. Расположи в один ряд при y=100 от x=50 с шагом 400. Выбери только подходящие порты по ID из описания MCP. Не пиши заголовки, пояснения и команды.',
        JSON.stringify(selected),
      ].join('\n');
      await w.handle({ op: 'ask', id: 'agent', chat, question });
      let reply = w.turns(chat)[0].answer;
      console.log('Agent proposed', reply.slice(0, 1700));
      proposed = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
      const keys = (rows) => rows.map((n) => n.kind).sort();
      const edges = (rows) => rows.map((n) => [n.from, n.output, n.to, n.input].join('/')).sort();
      if (
        !proposed.links.some((e) => e.from === 'development' && e.to === 'rag') ||
        proposed.links.filter((e) => e.from === 'dataset').length !== 1
      ) {
        await w.handle({
          op: 'ask',
          id: 'agent',
          chat,
          question:
            'Проверка плана выявила потерю или дублирование источника. В RAG нужны ровно два разных источника, выход с данными Development и строки Dataset. Исправь и верни полный JSON без пояснений.',
        });
        reply = w.turns(chat).at(-1).answer;
        console.log('Agent corrected', reply.slice(0, 1700));
        proposed = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
      }
      assert.deepEqual(keys(proposed.nodes), keys(nodes));
      assert.deepEqual(edges(proposed.links), edges(links));
    } finally {
      await w.close();
      connection.close();
    }
  }
  const plan = async (g) => validate(client, g, proposed.nodes, proposed.links);
  const act = (p, failure = false) => client('apply_graph', { projectId, planId: p.planId }, failure);
  const cancelled = act(await plan(initial), true);
  await expect(page.locator('.agent-preview')).toBeVisible();
  await page.keyboard.press('Escape');
  await cancelled;
  assert.equal((await client('get_project')).revision, initial.revision);
  console.log('Cancelled before commit');
  const stale = await plan(initial);
  await chromeCommand(page, 'New node', 'Project Settings');
  await expect(page.getByRole('article', { name: 'Project Settings' })).toBeVisible();
  await act(stale, true);
  const fresh = await client('get_project');
  const applying = act(await plan(fresh));
  await expect(page.locator('.agent-preview')).toBeVisible();
  await applying;
  const after = await client('get_project');
  assert.equal(after.nodes.length, 7);
  assert.equal(after.links.length, 5);
  assert.equal(after.revision, fresh.revision + 1);
  const address = (kind) => ({
    projectId,
    revision: after.revision,
    nodeId: after.nodes.find((node) => node.kind === kind).id,
  });
  assert.match(info.nodes.find((n) => n.kind === 'development').workspace, /Snapshot/);
  const dev = address('development');
  const read = async (kind) => (await client('inspect_node', address(kind))).data;
  await expect.poll(async () => (await read('development')).busy).toBe(false);
  assert.equal((await read('development')).settings.mode, 'Live');
  assert.equal((await read('study')).contextNodeId, address('rag').nodeId);
  assert.equal((await read('projectSettings')).settings.profile, 'Balanced');
  await client('configure_ai', { ...dev, setting: 'policy', value: 'Cloud Allowed' }, true);
  await client('configure_ai', { ...dev, revision: fresh.revision, setting: 'mode', value: 'Snapshot' }, true);
  await app.evaluate(() => {
    globalThis.decline = true;
  });
  await client('configure_ai', { ...dev, setting: 'mode', value: 'Snapshot' }, true);
  assert.equal((await read('development')).settings.mode, 'Live');
  await app.evaluate(() => {
    globalThis.decline = false;
  });
  await client('configure_ai', { ...dev, setting: 'mode', value: 'Snapshot' });
  assert.equal((await read('development')).settings.mode, 'Snapshot');
  const privateSource = 'private input 05b71e';
  const add = await page.evaluate((args) => window.forge.project.ai(args), {
    projectId,
    id: dev.nodeId,
    op: 'add',
    kind: 'text',
    value: privateSource,
  });
  assert.ok(add.ok);
  await expect.poll(async () => (await read('development')).pending).toBeGreaterThan(0);
  assert(!JSON.stringify(await read('development')).includes(privateSource));
  const forged = await page.evaluate((args) => window.forge.project.ai(args), {
    projectId,
    id: dev.nodeId,
    revision: after.revision,
    op: 'agentConfigure',
    setting: 'mode',
    value: 'Live',
  });
  assert.equal(forged.error?.code, 'FORBIDDEN');
  console.log('MCP inspection, reviewed edit, declined, stale, forged and out-of-scope changes OK');
  await button('Undo').click();
  await expect(page.locator('.ai-node')).toHaveCount(1);
  await expect(button('Redo')).toBeEnabled();
  assert.equal((await client('get_project')).nodes.length, 1);
  const grantRows = await page.evaluate(
    async () => (await window.forge.project.logsPage({ before: null, query: 'component:agents' })).value.rows
  );
  assert(grantRows.some((r) => r.details?.operation === 'agentLocalAccess' && r.outcome === 'success'));
  for (const outcome of ['success', 'canceled'])
    assert(
      grantRows.some((r) => r.details?.operation === 'aiDevelopment' && r.actor === 'Agent' && r.outcome === outcome)
    );
  if (!process.argv.includes('--actions')) {
    const profileStatus = (await client('get_settings', { includeAI: true })).ai;
    assert.equal(profileStatus.initialProfile, 'Balanced');
    assert.equal(profileStatus.clients.find((c) => c.id === 'Local').models, 0);
    const events = (await client('agent_logs', { component: 'ai' })).rows;
    assert(events.some((e) => e.details?.operation === 'aiSource'));
    assert(!JSON.stringify(events).includes(privateSource));
  }
  await chromeCommand(page, 'File', 'Agents');
  const local = page.locator('.agent-grants article').filter({ has: page.locator('strong').filter({ hasText: /^Local$/ }) });
  await expect(local).toContainText('Allowed');
  await expect(local).toContainText('Not checked');
  await button('AI Workspace').click();
  await expect(page.getByText('Build and inspect a graph', { exact: true }).first()).toBeVisible();
  await button('Documentation').click();
  await expect(page.locator('.documentation-article')).toContainText('configure_ai');
  await button('Back').click();
  await button('AI settings').click();
  await expect(page.locator('.ai-connections')).toContainText('Speech cache');
  const initialProfile = page.getByLabel('Initial profile for new AI projects');
  await initialProfile.selectOption('Eco');
  await expect(initialProfile).toHaveValue('Eco');
  await expect
    .poll(
      async () =>
        await page.evaluate(async () => (await window.forge.project.ai({ op: 'connections' })).value.initialProfile)
    )
    .toBe('Eco');
  await button('View AI logs').click();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveValue('component:ai workspace');
  await expect(page.getByRole('row').filter({ hasText: 'Change processing settings' })).toHaveCount(2);
  await expect(page.getByRole('row').filter({ hasText: 'Change initial project profile' })).toHaveCount(1);
  console.log('Agents · Local grants, audit actors, AI guide, settings and log shortcuts OK');
  console.log('A20 · conflict, revalidation, preview, apply, readback, undo OK');
} finally {
  for (const c of clients) await c.close();
  await app.close();
}
