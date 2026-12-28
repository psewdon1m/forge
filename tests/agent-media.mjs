import { oneParagraphDocx, onePagePdf, oneWorksheetXlsx } from './document-fixtures.mjs';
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
const run = await mkdtemp(path.join(parent, 'agent-media-'));
const profile = process.env.FORGE_TEST_COMPONENT_PROFILE || path.join(run, 'Profile');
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
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 })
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
  if (!process.env.FORGE_TEST_COMPONENT_PROFILE) await page.getByRole('button', { name: 'Allow access', exact: true }).click();
  assert.equal((await first).canvas, 'home');
  const { projectId } = await call('create_project', { parent: run, title: 'Studio' });
  const fixture = (name) => path.join(run, name);
  const grid = path.join(root, 'tests', 'fixtures', 'forge-test-grid.png');
  const video = fixture('test.mp4');
  const ffmpeg = path.join(root, '.local', 'metadata-tools', 'ffmpeg-9.1-essentials_build', 'bin', 'ffmpeg.exe');
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi',
    '-i', 'sine=frequency=440:sample_rate=48000', '-t', '4', '-c:v', 'libx264', '-c:a', 'aac', video]);
  await writeFile(fixture('paper.pdf'), onePagePdf('Test sheet'));
  await writeFile(fixture('word.docx'), oneParagraphDocx('Original text'));
  await writeFile(fixture('table.xlsx'), oneWorksheetXlsx('Original'));
  await answer(1);
  const files = (await request('import_files', { paths: [fixture('paper.pdf'), fixture('word.docx'), fixture('table.xlsx'), video] })).items;
  const [pdf, docx, table, movie] = files.map(item => item.nodeId);
  assert(files.every(item => item.nodeId));
  assert.match((await request('read_text', { nodeId: pdf })).pages[0], /Test sheet/);
  assert.match((await request('read_text', { nodeId: docx })).paragraphs[0], /Original text/);
  assert.equal((await request('read_text', { nodeId: table })).rows[0][0], 'Original');
  assert.equal((await inspect(movie)).data.format, 'mp4');
  const frame = await client.callTool({ name: 'preview_image', arguments: { projectId, revision: (await graph()).revision, nodeId: movie } });
  assert.equal(frame.content[1]?.type, 'image', frame.content[0].text);
  const monitors = ['frequencySpectrum', 'spectrogram', 'audioWaveform', 'oscilloscope', 'histogram', 'wavelength', 'zebra', 'waveform', 'vectorscope', 'rgbParade', 'falseColor', 'stopZone'];
  const editors = ['paper', 'word', 'sheet', 'timeline'];
  const ids = await plan([...editors.map(key => ({ key, kind: 'simpleEditor' })),
    ...monitors.map(kind => ({ key: kind, kind })),
    { key: 'board', kind: 'layout' }, { key: 'gallery', kind: 'gallery' }, { key: 'diagram', kind: 'scheme' }], [
    ...editors.map((key, i) => link(files[i].nodeId, 'file', key, 'files')),
    ...monitors.map((key, i) => link(movie, 'file', key, i < 4 ? 'audio' : 'media')),
  ]);
  const editor = (key, operation, options = {}) => request('editor_action', { nodeId: ids[key], operation, ...options });
  assert.match((await editor('paper', 'read')).pages[0], /Test sheet/);
  const changed = await editor('paper', 'pdf', { marks: [{ kind: 'text', page: 0, x: .2, y: .5, size: .05, text: 'New line' }] });
  assert(changed.bytes > 0);
  await editor('paper', 'pdf', { marks: [{ kind: 'cover', page: 0, x: .05, y: .1, w: .8, h: .5 }] });
  assert.equal((await editor('paper', 'read')).pages[0], '');
  await editor('word', 'docx', { find: 'Original', text: 'Updated' });
  assert.match((await editor('word', 'read')).paragraphs[0], /Updated text/);
  await editor('sheet', 'table', { edit: { kind: 'setCells', sheet: 0, row: 0, column: 0, values: [['Changed']] } });
  assert.equal((await editor('sheet', 'read')).workbook.sheets[0].rows[0].cells[0], 'Changed');
  console.log('PDF text and cover, Word, XLSX passed');
  for (const kind of monitors) {
    const data = await request('analyze_node', { nodeId: ids[kind], timeMs: 200 });
    assert.equal(data.kind, kind);
    if (kind === 'oscilloscope') assert(data.channels[0].length);
    if (kind === 'frequencySpectrum') assert(data.levelsDb.length);
    if (kind === 'spectrogram') assert(data.spectrogram.length);
    if (kind === 'audioWaveform') assert(data.envelope.length);
    if (kind === 'histogram' || kind === 'wavelength') assert(data.counts.length);
    if (['waveform', 'vectorscope', 'rgbParade'].includes(kind)) assert(data.density[0].total > 0);
    if (['falseColor', 'stopZone', 'zebra'].includes(kind)) assert(data.summary);
    console.log(kind, 'passed');
  }
  const reference = await request('add_reference', { x: 1000, y: 1000 });
  const preview = await client.callTool({ name: 'preview_image', arguments: { projectId, revision: (await graph()).revision, nodeId: reference.nodeId } });
  assert.equal(preview.content[1]?.type, 'image', preview.content[0].text);
  console.log('Reference Monitor passed');
  const clips = [{ start: 0, end: 1, track: 1, audio: false }, { start: 1, end: 3, at: 2, track: 3,
    adjustments: { tint: -.32, pillarbox: .08 }, audio: { start: 1, end: 3, at: 1.5, track: 2, volume: .6 } }];
  await editor('timeline', 'media', { recipe: { clips } });
  await editor('timeline', 'selectClip', { index: 1 });
  assert.equal((await editor('timeline', 'read')).recipe.clips.length, 2);
  await answer(1);
  const render = await request('run_workflow', { nodeId: ids.timeline });
  assert.equal(render.failed, 0, JSON.stringify(render));
  console.log('Video timeline and render passed');
  await answer(1);
  const imported = await request('import_files', { nodeId: ids.board, paths: [grid] });
  assert(imported.items[0].versionId);
  const mask = await request('analyze_node', { nodeId: ids.board, operation: 'auto_mask', versionId: imported.items[0].versionId });
  assert.notEqual(mask.versionId, imported.items[0].versionId);
  assert((await inspect(ids.board)).imported.some(item => item.versionId === mask.versionId));
  console.log('PASS: Framework import and Auto Mask');
  for (const nodeId of [ids.gallery, ids.diagram]) {
    await answer(1);
    const item = (await request('import_files', { nodeId, paths: [grid] })).items[0];
    assert(item.versionId, item.error);
  }
  assert.equal((await inspect(ids.gallery)).data.total, 1);
  await request('open_canvas', { canvasId: ids.diagram });
  assert((await graph()).nodes.some(node => node.kind === 'asset'));
  await request('open_canvas', { canvasId: 'space' });
  console.log('PASS: direct Gallery and Schematic imports');
  if (process.env.FORGE_TEST_COMPONENT_PROFILE) {
    await answer(1);
    const speechFile = fixture('voice.wav');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Add-Type -AssemblyName System.Speech\n" +
      "$speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()\n" +
      "$speaker.SetOutputToWaveFile($env:FORGE_VOICE_FIXTURE)\n" +
      "$speaker.Speak('The quick brown fox jumps over the lazy dog. Welcome to the studio. This is a recording test.')\n" +
      "$speaker.Dispose()"], { env: { ...process.env, FORGE_VOICE_FIXTURE: speechFile } });
    const [image, voice] = (await request('import_files', { paths: [grid, speechFile] })).items;
    const { videoMeta, photoMeta, pipeline } = await plan([{ key: 'videoMeta', kind: 'metadata' }, { key: 'photoMeta', kind: 'metadata' }, { key: 'pipeline', kind: 'editor' }],
      [link(voice.nodeId, 'file', 'videoMeta', 'files'), link(image.nodeId, 'file', 'photoMeta', 'files'), link(image.nodeId, 'file', 'pipeline', 'images')]);
    const scan = async (nodeId, options) => {
      const basic = await request('analyze_node', { nodeId });
      return (await request('analyze_node', { nodeId, operation: 'intelligence', resultId: basic.id, ...options })).report;
    };
    const speech = await scan(videoMeta, { transcribe: true, language: 'en' });
    console.log('Speech report', speech.checks.map(item => [item.name, item.status]));
    assert(speech.units.some(unit => unit.method === 'whisperTranscript' && unit.text.length));
    const objects = await scan(photoMeta, { objectQueries: ['grid'] });
    console.log('Objects report', objects.checks.map(item => [item.name, item.status]));
    assert(objects.checks.some(item => item.name === 'Requested objects' && item.status === 'complete'));
    await request('open_canvas', { canvasId: pipeline });
    const input = (await graph()).nodes.find(item => item.kind === 'import');
    const { viewer } = await plan([{ key: 'select', kind: 'selectObject', settings: { component: {
      kind: 'selectObject', prompt: 'grid', points: [{ x: .5, y: .5, include: true }], candidate: 0,
    } } }, { key: 'viewer', kind: 'view' }], [link(input.id, 'image', 'select', 'image'), link('select', 'image', 'viewer', 'image')]);
    const rendered = await client.callTool({ name: 'preview_image', arguments: { projectId, revision: (await graph()).revision,
      nodeId: pipeline, viewId: viewer } }, undefined, { timeout: 240000 });
    assert.equal(rendered.content[1]?.type, 'image', rendered.content[0].text);
    console.log('PASS: SAM 3 mask and viewer');
  }
} finally {
  await client.close();
  await app?.close();
}
