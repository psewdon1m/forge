import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';
import electron from 'electron';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { nativeToolPath } from '../apps/desktop/native-tool-path.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const bin = slot && path.join(slot, 'resources', 'bin');
const executable = bin ? path.join(bin, 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
const mediaTool = bin ? path.join(bin, 'metadata-tools', 'ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
const probeTool = bin ? path.join(bin, 'metadata-tools', 'ffprobe.exe') : process.env.FORGE_METADATA_FFPROBE;
const fixtureRoot = process.env.FORGE_METADATA_TEST_FIXTURES;
assert(executable && mediaTool && probeTool && fixtureRoot);

const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'metadata-speech-coverage-'));
const title = 'Video Speech Coverage';
const project = path.join(run, title);
const profile = path.join(installation ? path.dirname(installation) : run, 'Profile');
const timelineFile = path.join(run, 'public-timeline.jsonl');
const summaryFile = path.join(run, 'public-summary.json');
const filename = 'two-hour.mp4';
const source = path.join(project, filename);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const core = new CoreClient(executable);

function tool(program, args) {
  return execFileSync(nativeToolPath(program), args, { windowsHide: true, timeout: 30_000, encoding: 'utf8' });
}
async function request(message) {
  const reply = await core.request(message);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}

let app;
try {
  await request({ kind: 'createIn', parent: run, title });
  const start = await request({ kind: 'view' });
  const { projectId } = start.space;
  let revision = start.revision;
  async function apply(change) {
    revision = (await request({ kind: 'apply', request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
  }
  async function add(type, x) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: type, position: { x, y: 0 }, content: {
      kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: '{}',
    } } });
    return id;
  }
  const directory = await add('directory', 0);
  const targetId = await add('metadata', 310);
  const dataset = await add('dataset', 620);
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: targetId, portId: 'metadata' }, target: { nodeId: dataset, portId: 'data' } });
  core.close();

  const voice = path.join(fixtureRoot, 'jfk.wav');
  // Two sparse video frames span the real two-hour audio timeline without repeating expensive object inference.
  tool(mediaTool, ['-n', '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=64x48:r=1:d=2', '-i', voice, '-i', voice,
    '-filter:v', 'setpts=7199*PTS', '-filter_complex', '[1:a]aresample=16000,apad=whole_dur=12[a];[2:a]aresample=16000,apad=whole_dur=7200[b]',
    '-map', '0:v:0', '-map', '[a]', '-map', '[b]', '-fps_mode', 'vfr', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p',
    '-c:a', 'alac', '-movflags', '+faststart', '-t', '7200', source]);
  const measured = JSON.parse(tool(probeTool, ['-v', 'error', '-show_entries', 'format=duration:stream=index,codec_type,duration,nb_frames',
    '-of', 'json', source]));
  assert.equal(Number(measured.format.duration), 7200);
  assert.deepEqual(measured.streams.map(stream => [stream.codec_type, Number(stream.duration)]), [['video', 7200], ['audio', 12], ['audio', 7200]]);
  assert.equal(Number(measured.streams[0].nb_frames), 2);
  const sourceSha256 = digest(await readFile(source));

  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
    } });
  const page = await app.firstWindow();
  const browser = await app.browserWindow(page);
  await browser.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await browser.dispose();
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.project] });
    dialog.showSaveDialog = async (_window, input) => ({ canceled: false,
      filePath: input.title === 'Export video coverage timeline' ? files.timelineFile : files.summaryFile });
  }, { project, timelineFile, summaryFile });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  const call = (method, input) => page.evaluate(([method, input]) => window.forge.project[method](input), [method, input]);
  const value = async (method, input) => {
    const reply = await call(method, input);
    assert(reply.ok, JSON.stringify(reply.error));
    return reply.value;
  };
  const target = { projectId, targetId };
  let latest;
  await expect.poll(async () => {
    const status = await value('metadataStatus', target);
    latest = status.state === 'current' ? status.latest : undefined;
    return latest?.itemCount;
  }, { timeout: 45_000 }).toBe(1);
  const { files } = await value('metadataFiles', { ...target, resultId: latest.id, offset: 0, limit: 1 });
  assert.equal(files[0].asset.name, filename);
  const selection = { ...target, resultId: latest.id, versionId: files[0].asset.versionId, reportKind: 'intelligence' };
  let sample;
  await expect.poll(async () => {
    const report = await value('metadataReport', selection);
    sample = report?.checks.find(check => check.name === 'Speech transcription');
    return sample?.status;
  }, { timeout: 75_000 }).toBe('partial');
  assert.match(sample.detail, /12\.000-second sample of the first audio stream/u);
  const invalid = await call('metadataIntelligence', { ...selection, fullVideo: true, transcribe: true, language: 'en', speechLimitMs: -1 });
  assert.equal(invalid.error?.code, 'INVALID_INPUT');

  await openSpaceNode(page, page.locator(`.react-flow__node[data-id="${targetId}"]`));
  const inspector = page.getByRole('region', { name: 'Selected file fields' });
  await inspector.getByRole('button', { name: 'Intelligence', exact: true }).click();
  const panel = inspector.getByRole('region', { name: 'Intelligence analysis' });
  await panel.getByRole('checkbox', { name: 'Transcribe audio locally with Whisper' }).check();
  await panel.getByLabel('Speech coverage').selectOption({ label: '30 seconds total' });
  await panel.getByLabel('Full video speech language').selectOption('en');
  await panel.getByRole('button', { name: 'Analyze full video', exact: true }).click();
  const timeline = panel.getByRole('region', { name: 'Full video timeline' });
  await expect(timeline).toBeVisible({ timeout: 240_000 });
  await expect(timeline).toContainText('Speech analysis limit 30.000 s across all audio tracks');
  await expect(timeline).toContainText('7182.000 s beyond the speech limit');
  const report = await value('metadataReport', selection);
  const speech = report.checks.find(check => check.name === 'Speech transcription');
  assert.equal(speech.status, 'partial');
  assert.match(speech.detail, /analyzed 30\.000 s of 7212\.000 s of decoded audio/u);
  assert.equal(report.timeline.durationMs, 7_200_000);
  assert.equal(report.timeline.speechLimitMs, 30_000);
  assert.deepEqual(report.timeline.tracks.filter(track => track.kind === 'audio').map(({ speech }) => speech), [
    { status: 'complete', decodedMs: 12_000, asrMs: 12_000, silenceMs: 0, unavailableMs: 0, skippedLimitMs: 0 },
    { status: 'partial', decodedMs: 7_200_000, asrMs: 18_000, silenceMs: 0, unavailableMs: 0, skippedLimitMs: 7_182_000 },
  ]);

  const work = path.join(profile, 'privacy-work-v1');
  const candidates = (await readdir(work)).filter(name => name.startsWith('work-'));
  const timelines = await Promise.all(candidates.map(name => readFile(path.join(work, name, 'payload', 'timeline.jsonl'), 'utf8')
    .catch(error => { if (error.code !== 'ENOENT') throw error; })));
  const privateTimeline = timelines.find(text => text?.includes(sourceSha256));
  assert(privateTimeline);
  const records = privateTimeline.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(records.filter(item => item.type === 'frame').map(item => item.timeMs), [0, 7_199_000]);
  const submitted = records.filter(item => item.type === 'speechProvenance');
  assert.deepEqual(submitted.map(({ track, startMs, endMs }) => [track, startMs, endMs]), [[1, 0, 12_000], [2, 0, 18_000]]);
  assert(records.some(item => item.type === 'text' && item.method === 'whisperTranscript'));

  await timeline.getByRole('button', { name: 'Export video coverage timeline' }).click();
  await expect(panel.getByRole('status')).toHaveText('Video coverage exported.');
  const timelineText = await readFile(timelineFile, 'utf8');
  assert(!timelineText.includes(sourceSha256));
  assert.doesNotMatch(timelineText, /responseSha256|what your country can do/u);
  const publicRecords = timelineText.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(publicRecords[0].speechLimitMs, 30_000);
  assert.equal(publicRecords.at(-1).tracks[2].speech.skippedLimitMs, 7_182_000);
  await panel.getByRole('button', { name: 'Export content analysis summary' }).click();
  await expect(panel.getByRole('status')).toHaveText('Content analysis summary exported.');
  const summary = JSON.parse(await readFile(summaryFile, 'utf8'));
  const counts = Object.fromEntries(summary.counts);
  assert.equal(summary.coverage, 'partial');
  assert.equal(counts.speechLimitMilliseconds, 30_000);
  assert.equal(counts.decodedAudioMilliseconds, 7_212_000);
  assert.equal(counts.asrAudioMilliseconds, 30_000);
  assert.equal(counts.asrSkippedAtLimitMilliseconds, 7_182_000);
  const data = await value('datasetWorkbook', { projectId, nodeId: dataset });
  assert(data.workbook.sheets.some(sheet => sheet.rows.some(({ cells }) => cells[1] === 'Intelligence'
    && cells[2] === 'Audio beyond the speech analysis limit (ms)' && String(cells[3]) === '7182000')));
  assert.doesNotMatch(JSON.stringify(data), /what your country can do/u);
  assert.equal(digest(await readFile(source)), sourceSha256);
  const proof = { outcome: 'PASS', run, installed: Boolean(slot), sourceSha256, measured, speech, counts, decodedToEnd: true,
    privateTranscriptionKeptOutOfPublicOutputs: true, boundedSample: sample };
  await writeFile(path.join(run, 'observation.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify(proof));
} finally {
  core.close();
  await app?.close();
}
