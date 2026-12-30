import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'agent-domains-'));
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
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 30000 })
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
  await page.getByRole('button', { name: 'Allow access', exact: true }).click();
  assert.equal((await first).canvas, 'home');
  const { projectId } = await call('create_project', { parent: run, title: 'Studio' });
  const settings = await call('get_settings');
  await call('set_settings', { revision: settings.revision, preferences: { snapToGrid: !settings.preferences.snapToGrid } });
  assert.equal((await call('get_settings')).preferences.snapToGrid, !settings.preferences.snapToGrid);
  const components = await call('components', { operation: 'status' });
  assert(components.some(item => item.id === 'sam3'));
  await call('components', { operation: 'remove', component: 'sam3' }, true);
  await call('components', { operation: 'install', component: 'sam3' }, true);
  await call('components', { operation: 'cancel', component: 'sam3' });
  const report = await request('check_link', { address: 'https://example.com/' });
  assert.equal(report.host, 'example.com');
  assert.equal(report.level, 'green');
  const checked = await request('check_link', { address: 'https://github.com/example/repo?token=private-marker',
    expectedHost: 'other.example', expectedObject: 'another/repo' });
  assert(checked.findings.some(f => f.code === 'expected_host'));
  assert(checked.findings.some(f => f.code === 'expected_object'));
  assert.doesNotMatch(JSON.stringify(checked), /private-marker|https:\/\//);
  const catalog = await request('describe_nodes', { canvasId: 'space' });
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  assert(tools.includes('project_setup') && !tools.includes('git'));
  const setup = catalog.nodes.find(item => item.kind === 'projectSetup');
  assert.deepEqual(setup.actions, ['history', 'readme', 'agents']);
  const setupCard = await plan([{ key: 'setup', kind: 'projectSetup', x: 5400, y: 4000 }]);
  const nodeId = setupCard.setup;
  assert.deepEqual((await inspect(nodeId)).actions, setup.actions);
  await request('project_setup', { nodeId, operation: 'ssh' }, true);
  await request('project_setup', { nodeId: 'wrong-node', operation: 'history' }, true);
  for (const operation of setup.actions) await request('project_setup', { nodeId, operation });
  await request('project_setup', { nodeId, operation: 'agents' }, true);
  const journal = path.join(project, '.history');
  const entries = await Promise.all((await readdir(journal)).filter(name => name.includes('_setup')).map(name => readFile(path.join(journal, name), 'utf8')));
  assert.equal(entries.length, 3);
  assert(entries.every(entry => entry.includes('Activated by: Agent (Codex)')));
  await expect.poll(async () => {
    const { rows } = await call('agent_logs', { component: 'setup' });
    return rows.filter(row => row.actor === 'Agent' && entries.some(entry => entry.includes('[' + row.correlationId + ']'))).length;
  }).toBe(3);
  console.log('Project Setup MCP, conflicts and history attribution passed');
  for (const kind of ['git', 'translationTrainer']) {
    assert(!catalog.nodes.some(node => node.kind === kind));
    await request('validate_graph', { canvasId: 'space', nodes: [{ key: kind, kind }], links: [] }, true);
  }
  await request('git', { operation: 'read' }, true);
  const cards = await plan(['dataset', 'directory', 'sources', 'site', 'cinemaViewer', 'study',
    'typingTrainer', 'scheme', 'editor', 'linkInspection', 'gallery', 'palette', 'metadata', 'comparison']
    .map((kind, index) => ({ key: kind, kind, x: index % 5 * 380, y: Math.floor(index / 5) * 460 })));
  await answer(1);
  const image = (await request('import_files', { paths: [path.join(root, 'tests', 'fixtures', 'forge-test-grid.png')] })).items[0];
  await plan([], [link(image.nodeId, 'file', cards.palette, 'images'), link(image.nodeId, 'file', cards.metadata, 'files')]);
  await action({ kind: 'setPaletteColors', id: cards.palette, colors: 8 });
  await request('analyze_node', { nodeId: cards.palette, colors: 6 });
  const picture = { assetId: image.assetId, versionId: image.versionId };
  await action({ kind: 'editGallery', id: cards.gallery, items: [picture] });
  await action({ kind: 'setMetadataData', id: cards.metadata, detailed: true });
  await action({ kind: 'setMetadataData', id: cards.metadata, detailed: false });
  await action({ kind: 'setSpaceColor', id: cards.palette, color: 'blue' });
  await action({ kind: 'setSpaceColors', ids: [cards.palette, cards.gallery], color: 'green' });
  await action({ kind: 'resizeNode', id: cards.gallery, size: { width: 320, height: 260 } });
  const styled = (await graph()).nodes.find(item => item.id === cards.gallery);
  assert.equal(styled.color, 'green');
  assert.equal(styled.width, 320);
  const basic = await request('analyze_node', { nodeId: cards.metadata });
  const selection = { nodeId: cards.metadata, resultId: basic.id, versionId: image.versionId };
  assert.equal((await request('analyze_node', { ...selection, operation: 'files' })).total, 1);
  assert((await request('analyze_node', { ...selection, operation: 'deep' })).report);
  assert((await request('analyze_node', { ...selection, operation: 'forensic' })).report);
  console.log('Metadata deep and forensic reports passed');
  const monitors = ['histogram', 'waveform', 'rgbParade', 'vectorscope', 'wavelength', 'falseColor', 'stopZone', 'zebra'];
  const monitorIds = await plan(monitors.map(kind => ({ key: kind, kind })), monitors.map(kind => link(image.nodeId, 'file', kind, 'media')));
  for (const kind of monitors) {
    const data = await request('analyze_node', { nodeId: monitorIds[kind] });
    assert.equal(data.kind, kind);
    assert(data.width > 0 && data.height > 0);
    if (kind === 'histogram') assert.equal(data.counts[0].length, 256);
    else if (kind === 'wavelength') assert(data.counts.length > 0);
    else if (data.density) assert(data.density[0].total > 0);
    else assert(data.summary);
  }
  console.log('Workspace and settings');
  const arrow = await request('draw_arrow', { operation: 'straight', points: [{ x: 0, y: 1650 }, { x: 340, y: 1650 }] });
  await request('draw_arrow', { nodeId: arrow.nodeId, operation: 'bezier', points: [
    { x: 0, y: 1650 }, { x: 80, y: 1800 }, { x: 160, y: 1500 }, { x: 340, y: 1650 },
  ] });
  await action({ kind: 'moveSelection', placements: [{ id: arrow.nodeId, position: { x: 210, y: 1900 } }] });
  await request('space_action', { action: { kind: 'editTranslationTrainer', id: cards.typingTrainer, document: {} } }, true);
  const typing = (await inspect(cards.typingTrainer)).data;
  await action({ kind: 'editTypingTrainer', id: cards.typingTrainer, document: { ...typing, mode: 'custom', customText: 'Forge' } });
  assert.equal((await inspect(cards.typingTrainer)).data.customText, 'Forge');
  assert.equal((await inspect(cards.study)).kind, 'study');
  await action({ kind: 'editSources', id: cards.sources, links: [{ url: 'https://example.com/', title: 'Example' }] });
  assert.equal((await inspect(cards.sources)).data[0].host, 'example.com');
  await request('site_action', { nodeId: cards.sources, operation: 'proxy_status' });
  const local = await request('analyze_node', { nodeId: cards.linkInspection, operation: 'local', address: 'https://example.com/' });
  assert.equal(local.rows[0].host, 'example.com');
  const linkComparison = await request('analyze_node', { nodeId: cards.linkInspection, operation: 'local',
    address: 'https://github.com/example/repo?token=private-marker', expectedObject: 'other/repo' });
  assert.match(JSON.stringify(linkComparison), /expected_object/);
  assert.doesNotMatch(JSON.stringify(linkComparison), /private-marker/);
  const reportRead = await inspect(cards.linkInspection);
  assert.deepEqual(reportRead.data, []);
  const denied = await request('analyze_node', { nodeId: cards.linkInspection, operation: 'deep', address: 'https://example.com/' }, true);
  assert.match(JSON.stringify(denied), /consent_required/);
  const activity = (await call('agent_logs')).rows.filter(row => row.component === 'Link Inspection');
  assert(activity.some(row => row.actor === 'Agent' && row.details?.operation === 'inspectLinkLocal'));
  assert(activity.some(row => row.details?.operation === 'readLinkReport' && row.actor === 'Agent'));
  const rejected = activity.find(row => row.details?.operation === 'inspectLinkPage' && row.outcome === 'denied');
  assert(rejected);
  const directory = path.join(project, '.history');
  const historyFiles = (await readdir(directory)).filter(file => file.includes('_link-inspection-'));
  const records = await Promise.all(historyFiles.map(file => readFile(path.join(directory, file), 'utf8')));
  assert(records.some(record => record.includes(rejected.correlationId) && record.includes('Agent (Codex)')));
  assert.doesNotMatch(records.join(''), /private-marker|example\.com|github\.com|https:\/\//);
  console.log('Training, arrows, research, Sources and link checks');
  await action({ kind: 'editDataset', id: cards.dataset, edit: { kind: 'importText', title: 'Studio', text: 'Name,Count\nImage,1',
    options: { delimiter: 'comma', header: true, types: ['string', 'number'] } } });
  assert.equal((await inspect(cards.dataset)).data.workbook.sheets.length, 1);
  const save = async (nodeId, operation, filename) => {
    const destination = path.join(run, filename);
    await answer(1);
    await request('export_node', { nodeId, operation, destination });
    assert(existsSync(destination));
  };
  await save(cards.dataset, 'csv', 'studio.csv');
  await save(cards.dataset, 'tsv', 'studio.tsv');
  await save(cards.dataset, 'xlsx', 'studio.xlsx');
  assert.match(await readFile(path.join(run, 'studio.tsv'), 'utf8'), /"Image"\t"1"/);
  assert.equal((await readFile(path.join(run, 'studio.xlsx'))).subarray(0, 2).toString(), 'PK');
  const listing = (await inspect(cards.directory)).data;
  await request('directory_action', { nodeId: cards.directory, directoryChange: {
    kind: 'createFolder', parent: [], folderVersion: listing.folderVersion, name: 'Studio files',
  } });
  assert((await inspect(cards.directory)).data.entries.some(entry => entry.name === 'Studio files'));
  await action({ kind: 'setDirectoryFolder', id: cards.directory, folder: ['Studio files'] });
  await action({ kind: 'setDirectoryFolder', id: cards.directory, folder: [] });
  await action({ kind: 'setDirectoryExclusion', id: cards.directory, folder: ['Studio files'], excluded: true });
  await action({ kind: 'setDirectoryExclusion', id: cards.directory, folder: ['Studio files'], excluded: false });
  console.log('Dataset and Directory');
  const open = canvasId => request('open_canvas', { canvasId });
  const { memo } = await plan([{ key: 'memo', kind: 'note', text: 'Travel between canvases' }]);
  await request('copy_selection', { operation: 'duplicate', canvasId: 'space', ids: [memo] });
  await answer(1);
  const figure = (await request('import_files', { paths: [path.join(root, 'tests', 'fixtures', 'forge-test-grid.png')], x: 4200, y: 2800 })).items[0];
  const { figNote } = await plan([{ key: 'figNote', kind: 'note', text: 'Group note', x: 4500, y: 2800 }]);
  await action({ kind: 'groupSelection', ids: [figNote, figure.nodeId] });
  const selectedGroup = (await graph()).groups.find(item => item.members.includes(figNote));
  assert(selectedGroup?.members.includes(figure.nodeId));
  assert.equal(selectedGroup.members.length, 2);
  await action({ kind: 'resizeGroup', id: selectedGroup.id, frame: { ...selectedGroup.frame,
    size: { width: selectedGroup.frame.size.width + 40, height: selectedGroup.frame.size.height + 20 } } });
  await open(cards.scheme);
  const shapes = await plan([{ key: 'a', kind: 'rectangle', text: 'Start', x: 0, y: 0 },
    { key: 'b', kind: 'ellipse', text: 'End', x: 420, y: 0 }], [{ from: 'a', to: 'b' }]);
  const canvas = (operation, args) => request('canvas_action', { canvasId: cards.scheme, operation, ...args });
  await canvas('edit_link', { nodeId: (await graph()).links[0].id, route: 'straight', text: 'Flow' });
  const document = (await inspect(cards.scheme)).document;
  await canvas('replace', { document: { ...document, elements: document.elements.map(node =>
    node.id === shapes.a ? { ...node, text: 'Updated start' } : node) } });
  assert.equal((await graph()).nodes.find(node => node.id === shapes.a).text, 'Updated start');
  await canvas('group', { ids: [shapes.a, shapes.b], title: 'Flow' });
  assert.equal((await graph()).groups.length, 1);
  await save(cards.scheme, 'json', 'diagram.json');
  await save(cards.scheme, 'pdf', 'diagram.pdf');
  await canvas('delete', { ids: [shapes.a] });
  assert.equal((await graph()).nodes.length, 1);
  const transfer = operation => request('copy_selection', { canvasId: cards.scheme, operation, ids: [operation === 'from_space' ? memo : copied.id] });
  await transfer('from_space');
  const copied = (await graph()).nodes.find(item => item.text === 'Travel between canvases');
  assert(copied);
  await transfer('to_space');
  await request('copy_selection', { canvasId: cards.scheme, operation: 'from_space', ids: [selectedGroup.id], x: 500, y: 1000 });
  const copiedGroup = (await graph()).groups.find(group => group.members.length === 2);
  assert(copiedGroup, JSON.stringify((await graph()).groups));
  await request('copy_selection', { canvasId: cards.scheme, operation: 'to_space', ids: [copiedGroup.id], x: 2000, y: 0 });
  await open('space');
  assert.equal((await graph()).nodes.filter(item => item.text === 'Travel between canvases').length, 3);
  await plan([], [link(image.nodeId, 'file', cards.editor, 'images')]);
  const secondImage = path.join(run, 'second.png');
  await writeFile(secondImage, await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'blue';
    ctx.fillRect(0, 0, 64, 64);
    return Array.from(new Uint8Array(await (await fetch(canvas.toDataURL())).arrayBuffer()));
  }).then(bytes => Buffer.from(bytes)));
  await answer(1);
  const second = (await request('import_files', { paths: [secondImage] })).items[0];
  await plan([], [link(image.nodeId, 'file', cards.comparison, 'sources'), link(second.nodeId, 'file', cards.comparison, 'sources')]);
  const choices = (await inspect(cards.comparison)).data.sources;
  assert.equal(choices.length, 2);
  const [left, right] = choices.map(({ linkId, sourceRevision, items }) => ({ linkId, sourceRevision, versionId: items[0].versionId }));
  const comparison = await request('analyze_node', { nodeId: cards.comparison, left, right });
  assert.equal(comparison.mode, 'images');
  await action({ kind: 'disconnect', id: left.linkId });
  assert.equal((await inspect(cards.comparison)).data.sources.length, 1);
  await request('run_pipeline_batch', { nodeId: cards.editor });
  assert((await inspect(cards.editor)).batch);
  await open(cards.editor);
  const pipeline = await graph();
  const input = pipeline.nodes.find(item => item.kind === 'import');
  const result = await plan([{ key: 'viewer', kind: 'view', x: 440, y: 600 }], [link(input.id, 'image', 'viewer', 'image')]);
  const mask = await plan([{ key: 'mask', kind: 'shapeMask', settings: {
    shapeMask: { geometry: { kind: 'polygon', points: [[.1, .1], [.9, .1], [.5, .9]] }, feather: .05, opacity: 1, invert: false },
  } }]);
  assert.equal((await graph()).nodes.find(node => node.id === mask.mask).settings.shapeMask.geometry.kind, 'polygon');
  await request('canvas_action', { canvasId: cards.editor, operation: 'group', ids: [result.viewer], title: 'Viewer' });
  const group = (await graph()).groups[0];
  await request('canvas_action', { canvasId: cards.editor, operation: 'resize_group', nodeId: group.id,
    frame: { ...group.frame, size: { ...group.frame.size, width: group.frame.size.width + 10 } } });
  assert.equal((await graph()).groups[0].label, 'Viewer');
  const template = await request('canvas_action', { canvasId: cards.editor, operation: 'save_template', nodeId: group.id, title: 'Viewer' });
  await request('canvas_action', { canvasId: cards.editor, operation: 'insert_template', nodeId: template.id, x: 1000, y: 0 });
  assert.equal((await graph()).groups.length, 2);
  await call('remove_template', { nodeId: template.id, canvasId: 'pipeline' });
  await request('canvas_action', { canvasId: cards.editor, operation: 'ungroup', nodeId: group.id });
  assert.equal((await graph()).groups.length, 1);
  await open('space');
  console.log('Schematic, Pipeline and templates');
  const history = await request('project_history', {});
  assert(history.revisions.length);
  await open(cards.site);
  assert.equal((await graph()).node.kind, 'site');
  await expect.poll(async () => {
    const reply = await client.callTool({ name: 'site_action', arguments: { projectId, revision: (await graph()).revision, nodeId: cards.site, operation: 'mute' } });
    return reply.isError !== true;
  }).toBe(true);
  await open('space');
  await open(cards.cinemaViewer);
  assert.equal((await graph()).node.kind, 'cinemaViewer');
  await open('space');
  console.log('Web and Cinema');
  const before = await graph();
  const { temp } = await plan([{ key: 'temp', kind: 'note', text: 'Roll back' }]);
  const revisions = (await request('project_history', {})).revisions;
  assert(revisions.some(item => item.revision === before.revision));
  await action({ kind: 'restoreRevision', revision: before.revision });
  assert(!(await graph()).nodes.some(node => node.id === temp));
  const { signal } = await plan([
    { key: 'documents', kind: 'documents', settings: { revisionSources: 3, folder: 'Revisions' } },
    { key: 'signal', kind: 'signalButton' }, { key: 'saver', kind: 'saver', settings: { folder: 'Revisions' } },
  ], [link('signal', 'signal', 'documents', 'trigger'), link('documents', 'archive', 'saver', 'files'),
    link('documents', 'exportPath', 'saver', 'exportPath'), link('documents', 'signal', 'saver', 'trigger')]);
  await answer(1);
  const docRun = await request('run_workflow', { nodeId: signal });
  assert.equal(docRun.failed, 0, JSON.stringify(docRun));
  console.log('Revision', docRun.steps);
  const [revisionArchive] = await readdir(path.join(project, 'Revisions'));
  assert(revisionArchive.endsWith('.zip'));
  await answer(1);
  const archive = await request('archive_project', {});
  console.log('Archive', archive);
  await request('close_project', {});
  await call('activate_project', { nodeId: projectId });
  assert.equal((await graph()).projectId, projectId);
  await request('close_project', {});
  const notes = await call('create_project', { parent: run, title: 'Notes' });
  await action({ kind: 'renameProject', title: 'Notes revised' });
  assert.equal((await graph()).title, 'Notes revised');
  await plan([{ key: 'note', kind: 'note', text: 'Merged memo' }]);
  await request('close_project', {});
  await call('activate_project', { nodeId: projectId });
  await call('activate_project', { nodeId: notes.projectId, background: true });
  assert.equal((await graph()).projectId, projectId);
  assert((await call('list_projects')).tabs.some(tab => tab.id === notes.projectId && !tab.active));
  await call('activate_project', { nodeId: notes.projectId });
  assert.equal((await graph()).projectId, notes.projectId);
  await call('activate_project', { nodeId: projectId });
  await answer(1);
  await request('merge_project', { directory: path.join(run, 'Notes') });
  assert((await graph()).nodes.some(item => item.kind === 'note'));
  await request('close_project', {});
  await answer(1);
  await answer(1);
  await call('restore_project', { archive: path.join(project, archive.archive), parent: run });
  assert.notEqual((await graph()).projectId, projectId);
  await request('close_project', {});
  await answer(1);
  await answer(1);
  await call('restore_project', { archive: path.join(project, 'Revisions', revisionArchive), parent: run, documentation: true });
  const restored = await graph();
  assert.notEqual(restored.projectId, projectId);
  assert(restored.nodes.some(node => node.id === cards.metadata));
  console.log('PASS: agent domain operations');
} finally {
  await client.close();
  await app?.close();
}
