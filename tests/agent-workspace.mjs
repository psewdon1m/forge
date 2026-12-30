import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import pdfLib from 'pdf-lib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'agent-workspace-'));
const profile = path.join(run, 'Profile');
const source = path.join(run, 'test.py');
const folder = path.join(run, 'Export');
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
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 30000 });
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
const execute = (nodeId, denied = false) => request('run_workflow', { nodeId }, denied);
const inspect = nodeId => request('inspect_node', { nodeId });

try {
  await launch();
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [
    path.join(profile, 'MCP', 'forge-mcp.mjs'), 'Codex', profile,
  ] }));
  const first = graph();
  await page.getByRole('button', { name: 'Allow access', exact: true }).click();
  assert.equal((await first).canvas, 'home');
  const { projectId } = await call('create_project', { parent: run, title: 'Studio' });
  await call('create_project', { parent: run, title: 'Duplicate' }, true);
  await request('import_files', { paths: [source] }, true);
  assert.equal((await graph()).nodes.length, 0);
  await answer(1);
  const note = path.join(run, 'readme.txt');
  await writeFile(note, 'Original');
  const imported = await request('import_files', { paths: [source, note, path.join(root, 'tests', 'fixtures', 'forge-test-grid.png')] });
  const textId = imported.items[1].nodeId;
  await request('edit_text', { nodeId: textId, text: 'Revised' });
  assert.equal((await request('read_text', { nodeId: textId })).text, 'Revised');
  assert.equal(await readFile(note, 'utf8'), 'Original');
  const image = await client.callTool({ name: 'preview_image', arguments: {
    projectId, revision: (await graph()).revision, nodeId: imported.items[2].nodeId,
  } });
  assert.equal(image.content[1].type, 'image');
  assert.equal(Buffer.from(image.content[1].data, 'base64').toString('ascii', 1, 4), 'PNG');
  assert.equal(imported.items[0].format, 'py');
  const file = imported.items[0].nodeId;
  const frame = { id: 'cover', name: 'Cover', x: 0, y: 0, width: 800, height: 450, fill: '#211C19', items: [
    { id: 'heading', text: 'Studio', kind: 'text', x: 60, y: 90, width: 660, height: 100, fontSize: 64, fill: '#FAFAFA' },
  ] };
  const job = { id: 'pdf', name: 'Presentation', kind: 'presentation', format: 'pdf', resolution: 'screen',
    frameIds: ['cover'], pdfName: 'Studio', active: true, folder };
  const ids = await plan([
    { key: 'run', kind: 'signalButton', x: 0, y: 430 },
    { key: 'editor', kind: 'simpleEditor', x: 400, y: 0 },
    { key: 'shell', kind: 'terminal', x: 800, y: 0 },
    { key: 'lamp', kind: 'indicator', x: 800, y: 440 },
    { key: 'book', kind: 'layout', x: 1200, y: 0, settings: { frames: [frame], jobs: [job], workspace: { snapping: false, guides: [{ id: 'top', axis: 'y', position: 90 }] } } },
  ], [link(file, 'file', 'editor', 'files'), link('editor', 'files', 'shell', 'files'), link('run', 'signal', 'shell', 'trigger'), link('shell', 'signal', 'lamp', 'trigger')]);
  const { prose } = await plan([{ key: 'prose', kind: 'simpleEditor' }], [link(textId, 'file', 'prose', 'files')]);
  await request('editor_action', { nodeId: prose, operation: 'text', text: 'Edited in Editor' });
  assert.equal((await request('editor_action', { nodeId: prose, operation: 'read' })).text, 'Edited in Editor');
  const { photo } = await plan([{ key: 'photo', kind: 'simpleEditor' }], [link(imported.items[2].nodeId, 'file', 'photo', 'files')]);
  await request('editor_action', { nodeId: photo, operation: 'media', recipe: { flipX: true } });
  assert.equal((await request('editor_action', { nodeId: photo, operation: 'read' })).recipe.flipX, true);
  await request('open_canvas', { canvasId: ids.book });
  assert.equal((await graph()).frames[0].name, 'Cover');
  assert.equal((await graph()).workspace.snapping, false);
  assert.equal((await graph()).workspace.guides[0].position, 90);
  await request('open_canvas', { canvasId: 'space' });
  await request('fit_all', {});
  await execute(ids.book, true);
  assert.equal(existsSync(folder), false);
  await answer(1);
  const exportRun = await execute(ids.book);
  assert.equal(exportRun.failed, 0);
  const history = path.join(project, '.history');
  const reports = async pulse => (await Promise.all((await readdir(history)).map(name => readFile(path.join(history, name), 'utf8'))))
    .filter(line => line.includes('[' + pulse + ']'));
  assert.match((await reports(exportRun.pulse))[0], /Activated by: Agent \(Codex\)/);
  const exported = await pdfLib.PDFDocument.load(await readFile(path.join(folder, 'Studio.pdf')));
  assert.equal(exported.getPageCount(), 1);
  assert.equal((await inspect(ids.book)).jobs[0].resolution, 'screen');
  await answer(1);
  const quick = await request('run_workflow', { nodeId: ids.book, layoutExport: { mode: 'quick', format: 'png', folder, frameIds: ['cover'] } });
  assert.equal(quick.failed, 0);
  assert((await readdir(folder)).some(name => name.endsWith('.png')));
  await execute(ids.run, true);
  await answer(1);
  const direct = await execute(ids.run);
  assert.equal(direct.steps[0].terminal.exitCode, 0);
  assert.match(direct.steps[0].terminal.output, /Direct source/);
  const chain = await reports(direct.pulse);
  assert(chain.length >= 2);
  assert(chain.every(line => line.includes('Activated by: Agent (Codex)')));
  await expect.poll(async () => (await call('agent_logs')).rows.some(row => row.correlationId === direct.pulse && row.actor === 'Agent')).toBe(true);
  await request('edit_python', { nodeId: ids.editor, text: 'print("Edited through MCP")' });
  await execute(ids.run, true);
  await answer(2);
  const edited = await execute(ids.run);
  assert.match(edited.steps[0].terminal.output, /Edited through MCP/);
  const prompts = await app.evaluate(() => globalThis.prompts);
  assert(prompts.some(p => p.detail.includes('test.py') && p.buttons.includes('Allow for profile')));
  assert(prompts.some(p => p.detail.includes('Export') && p.buttons.includes('Allow once')));
  assert.equal((await execute(ids.run)).failed, 0);
  assert.equal(await app.evaluate(() => globalThis.prompts.length), prompts.length);
  await request('edit_python', { nodeId: ids.editor, text: 'import time\nprint("waiting")\ntime.sleep(30)' });
  const running = execute(ids.run);
  await expect.poll(async () => (await client.callTool({ name: 'stop_terminal', arguments: { projectId, nodeId: ids.shell } })).content[0].text)
    .toContain('"stopped":true');
  assert.equal((await running).failed, 1);
  await request('close_project', {});
  assert.equal((await graph()).canvas, 'home');
  assert((await call('list_projects')).projects.some(item => item.id === projectId));
  await app.close();
  await launch();
  await call('open_project', { directory: project });
  assert.equal((await graph()).projectId, projectId);
  assert.equal((await execute(ids.book)).failed, 0);
  assert.equal(await app.evaluate(() => globalThis.prompts.length), 0);
  const { tasks, calendar } = await plan([{ key: 'tasks', kind: 'checklist' }, { key: 'calendar', kind: 'calendar' }]);
  await action({ kind: 'editChecklist', id: tasks, items: [{ id: crypto.randomUUID(), label: 'Check the exported deck', done: false }] });
  assert.equal((await inspect(tasks)).data.items[0].label, 'Check the exported deck');
  await action({ kind: 'editCalendar', id: calendar, entries: [
    { id: crypto.randomUUID(), date: '2026-12-28', label: 'Review', task: false, color: 'green' },
  ] });
  assert.equal((await inspect(calendar)).data.entries[0].label, 'Review');
  const { a, b } = await plan([{ key: 'a', kind: 'note', x: 40, y: 900, text: 'One' },
    { key: 'b', kind: 'note', x: 360, y: 900, text: 'Two' }]);
  await action({ kind: 'groupSelection', ids: [a, b] });
  const group = (await graph()).groups.find(g => g.members.includes(a));
  assert(group?.members.includes(b));
  await action({ kind: 'renameGroup', id: group.id, label: 'Notes' });
  const template = await request('save_template', { nodeId: group.id, title: 'Notes' });
  assert((await call('list_templates')).templates.some(item => item.id === template.id));
  await action({ kind: 'insertTemplate', templateId: template.id, position: { x: 1600, y: 1200 } });
  assert.equal((await graph()).groups.length, 2);
  await request('save_project', {});
  assert((await request('archive_project', {})).archive);
  for (let index = 1; index <= 32; index++) {
    await request('save_template', { nodeId: group.id, title: 'Template ' + String(index).padStart(2, '0') });
  }
  await action({ kind: 'ungroup', id: group.id });
  await action({ kind: 'deleteSelection', ids: [a, b] });
  assert(!(await graph()).nodes.some(n => n.id === a));
  await action({ kind: 'undo' });
  assert((await graph()).nodes.some(n => n.id === a));
  await action({ kind: 'redo' });
  assert(!(await graph()).nodes.some(n => n.id === a));
  const { chromeCommand } = await import('./chrome-command.mjs');
  await page.setViewportSize({ width: 860, height: 560 });
  await chromeCommand(page, 'File', 'Templates');
  const library = page.getByRole('main', { name: 'Templates' });
  await expect(library.getByRole('article')).toHaveCount(33);
  assert(await library.evaluate(element => element.scrollHeight > element.clientHeight &&
    element.scrollWidth <= element.clientWidth && getComputedStyle(element).scrollbarWidth === 'none' &&
    getComputedStyle(element, '::-webkit-scrollbar').display === 'none'));
  await library.hover();
  await page.mouse.wheel(0, 10000);
  await expect(library.getByRole('button', { name: 'Delete Template 32' })).toBeInViewport();
  await library.press('Home');
  await expect(library.getByRole('button', { name: 'Space', exact: true })).toBeInViewport();
  await page.setViewportSize({ width: 1440, height: 900 });
  await chromeCommand(page, 'File', 'Agents');
  const panel = page.getByRole('main').filter({ has: page.getByRole('heading', { name: 'Agents', exact: true }) });
  await expect(panel).toContainText('Allowed for profile');
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(panel).toContainText('forge-mcp.mjs');
  const sections = panel.getByRole('navigation', { name: 'Agent sections' });
  await expect(sections.getByRole('button')).toHaveCount(8);
  for (const name of ['First task', 'Canvases and files', 'Workflows and analysis', 'AI Workspace', 'MCP tools', 'Troubleshooting']) {
    await sections.getByRole('button', { name, exact: true }).click();
    await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  await sections.getByRole('button', { name: 'MCP tools', exact: true }).click();
  await panel.getByRole('button', { name: 'Documentation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'MCP tools', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open Agents', exact: true }).click();
  await expect(panel.getByRole('heading', { name: 'MCP tools', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 600, height: 540 });
  await panel.getByRole('combobox', { name: 'Agent section' }).selectOption('agent-connect');
  const scroll = panel.locator('.documentation-scroll');
  assert(await scroll.evaluate(element => element.scrollHeight > element.clientHeight &&
    element.scrollWidth <= element.clientWidth && getComputedStyle(element).scrollbarWidth === 'none'));
  await scroll.press('End');
  await expect(panel.getByText(/Save the configuration and refresh/)).toBeInViewport();
  await panel.getByRole('combobox', { name: 'Agent section' }).selectOption('agent-bridge');
  await page.setViewportSize({ width: 1440, height: 900 });
  await panel.getByRole('button', { name: 'Reset workflow permission' }).first().click();
  await expect(panel).toContainText('Ask each time');
  await panel.getByRole('button', { name: 'Revoke access' }).first().click();
  await expect(panel.getByRole('button', { name: 'Disconnect agents' })).toBeDisabled();
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'MCP', 'access.json'), 'utf8')), {});
  console.log('PASS: MCP project, import, Editor, Terminal, profile approval, external PDF, groups, undo and redo');
} finally {
  await client.close();
  await app?.close();
}
