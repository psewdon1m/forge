import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import executablePath from 'electron';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { wavForSpeech } from '../apps/desktop/metadata-intelligence-content.mjs';
import { chromeCommand, openSpaceNode } from './chrome-command.mjs';
import { oneParagraphDocx, oneWorksheetXlsx } from './document-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const parent = installation ? tmpdir() : path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'fi-intelligence-'));
const title = 'Intelligence qualification';
const project = path.join(run, title);
const make = command => assert.equal(command.ok, true, JSON.stringify(command.error));
const sourceDigest = data => createHash('sha256').update(data).digest('hex');
const corePath = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe')
  : process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const core = new CoreClient(corePath);
const runtime = process.env.FORGE_METADATA_TEST_FIXTURES ?? path.join(parent, 'file-intelligence-stage3');
const images = process.env.FORGE_C2PA_TEST_FIXTURES ?? path.join(runtime, 'c2patool', 'sample');
const profile = installation ? path.join(path.dirname(installation), 'Profile') : path.join(run, 'Profile');
const mediaTool = slot ? path.join(slot, 'resources', 'bin', 'metadata-tools', 'ffmpeg.exe') : process.env.FORGE_MEDIA_FFMPEG;
const fullVideo = Boolean(slot) || process.env.FORGE_TEST_FULL_VIDEO === '1';
const save = path.join(run, 'metadata-intelligence.json');
const timelineSave = path.join(run, 'metadata-video.jsonl');
let app, speech;

async function request(command) {
  const response = await core.request(command);
  make(response);
  return response.value;
}

function chunk(type, payload) {
  const result = Buffer.concat([Buffer.alloc(4), Buffer.from(type), Buffer.from(payload), Buffer.alloc(4)]);
  result.writeUInt32BE(result.length - 12);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

async function startSpeech() {
  const reserve = createServer();
  await new Promise((resolve, reject) => reserve.on('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = reserve.address();
  await new Promise(resolve => reserve.close(resolve));
  const program = path.join(runtime, 'whisper-test-runtime', 'Release', 'whisper-server.exe');
  speech = spawn(program, ['--host', '127.0.0.1', '--port', String(port), '--model', path.join(runtime, 'ggml-tiny.en.bin'),
    '--no-gpu', '--threads', '3'], { cwd: path.dirname(program), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  let launchError;
  speech.stderr.on('data', part => { if (log.length < 12_000) log += part; });
  speech.once('error', error => { launchError = error; });
  for (let i = 0; i < 100; i++) {
    if (launchError || speech.exitCode !== null) throw new Error('Local Whisper failed to start.\n' + log, { cause: launchError });
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(250) });
      await response.body?.cancel();
      if (response.ok) return port;
    } catch {}
    await delay(150);
  }
  throw new Error('Local Whisper did not become ready.\n' + log);
}

function fixtureTool(program, args) {
  execFileSync(path.toNamespacedPath(program), args, { windowsHide: true, stdio: 'pipe', timeout: 30_000 });
}

function windowsProbe(script) {
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 20_000,
  }).trim();
}

function windowsOcrLanguage() {
  return windowsProbe(`$ErrorActionPreference = 'Stop'
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -ne $engine) { $engine.RecognizerLanguage.LanguageTag }
    else { [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1 -ExpandProperty LanguageTag }`);
}

try {
  const ocrLanguage = fullVideo ? 'en+ru' : windowsOcrLanguage();
  const language = ocrLanguage.split('-')[0];
  const scanText = {
    en: ['MOSCOW', 'VERIFICATION'],
    ru: ['МОСКВА', 'ПРОВЕРКА'],
    'en+ru': ['MOSCOW', 'VERIFICATION', 'РУССКИЙ ТЕКСТ'],
  }[language];
  assert(scanText, 'The Windows qualification image needs an English or Russian OCR language. Detected: ' + ocrLanguage);
  const matchesScanText = (unit, line) => unit.method === (fullVideo ? 'portableOcr' : 'windowsOcr') &&
    unit.text.toUpperCase().includes(scanText[line]);
  const port = !slot && !process.env.FORGE_OBJECT_RUNTIME ? await startSpeech() : undefined;
  app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : executablePath, args: slot ? [] : [root],
    env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
      ...(port ? { FORGE_QUALIFICATION_TRANSCRIPTION_PORT: String(port) } : {}),
    } });
  const page = await app.firstWindow();
  const browserWindow = await app.browserWindow(page);
  await browserWindow.evaluate(window => window.webContents.setBackgroundThrottling(false));
  await browserWindow.dispose();
  const image = Buffer.from(await page.evaluate(words => {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 360;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, 1024, 360);
    context.fillStyle = 'black';
    context.font = 'bold 76px Arial';
    words.forEach((word, index) => context.fillText(word, 54, 94 + index * 111));
    return canvas.toDataURL('image/png').split(',')[1];
  }, scanText), 'base64');

  const png = Buffer.concat([image.subarray(0, -12), chunk('tEXt', 'prompt\0' + JSON.stringify({
    1: { class_type: 'CheckpointLoader' }, 2: { class_type: 'KSampler', inputs: { model: ['1', 0] } },
  })), image.subarray(-12)]);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([640, 360]).drawText('The invoice and payment for the approved budget.', { x: 30, y: 250, size: 16, font });
  const raster = await pdf.embedPng(image);
  pdf.addPage([640, 360]).drawImage(raster, { x: 10, y: 45, width: 620, height: 230 });
  const duplicate = 'The budget and payment report was prepared for review before the invoice and project records were qualified.';
  const voice = await readFile(path.join(runtime, 'jfk.wav'));
  const fixture = {
    '01-notes.txt': duplicate + '\nPlease email finance@example.test by 2026-12-15.\n',
    '02-related.md': '# Report\n' + duplicate + '\nThe reviewed financial report is current.\n',
    '03-pages.pdf': Buffer.from(await pdf.save()),
    '04-scan.png': png,
    '05-speech.wav': voice,
    '06-captions.srt': Buffer.from('1\n00:00:00,100 --> 00:00:01,400\nThe meeting agenda\n\n2\n00:00:01,500 --> 00:00:02,500\nReview all attendees\n'),
    '07-person.png': await readFile(path.join(runtime, 'astronaut.png')),
    '08-vector.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><title>Technical configuration</title><text>Check the server protocol.</text></svg>'),
    '09-large.txt': Buffer.from('word '.repeat(220_000) + '\nReadable text after the oversized line.\n'),
    '10-data.json': Buffer.from('{"status":"approved","date":"2026-12-15","purpose":"Report"}\n'),
    '11-unknown.bin': Buffer.from('001120deaae755ffab00', 'hex'),
    '12-broken.pdf': Buffer.from('%PDF-1.6\ndamaged file\n'),
    '14-word.docx': oneParagraphDocx('The server configuration defines its secure protocol.'),
    '15-sheet.xlsx': oneWorksheetXlsx('2026-12-15'),
  };
  await request({ kind: 'createIn', parent: run, title });
  await Promise.all(Object.entries(fixture).map(([name, data]) => writeFile(path.join(project, name), data)));
  fixtureTool(mediaTool, ['-v', 'error', '-loop', '1', '-i', path.join(project, '04-scan.png'),
    '-i', path.join(project, '06-captions.srt'), '-t', '4', '-vf', 'scale=512:-2', '-c:v', 'libx264', '-threads', '1',
    '-c:s', 'mov_text', '-pix_fmt', 'yuv420p', path.join(project, '13-video.mp4')]);
  if (fullVideo) {
    const late = path.join(run, 'late.srt');
    const alternate = path.join(run, 'alternate.srt');
    await writeFile(path.join(project, '17-c2pa.jpg'), await readFile(path.join(images, 'C.jpg')));
    await writeFile(late, '1\n00:01:08,100 --> 00:01:12,400\nSubtitles at the end of the timeline.\n');
    await writeFile(alternate, '1\n00:01:09,200 --> 00:01:13,000\nSecond source track near the end.\n');
    const movie = path.join(project, '16-full-video.mp4');
    const photo = path.join(run, 'fixture-frame.rgb');
    const media = path.join(run, 'fixture-video.rgb');
    const recording = path.join(run, 'fixture-voice.pcm');
    const lateAudio = path.join(run, 'late-audio.wav');
    const silentAudio = path.join(run, 'silent-audio.wav');
    fixtureTool(mediaTool, ['-v', 'error', '-i', path.join(project, '07-person.png'),
      '-vf', 'scale=240:240,pad=320:240:40:0', '-frames:v', '1', '-threads', '1', '-pix_fmt', 'rgb24',
      '-f', 'rawvideo', photo]);
    fixtureTool(mediaTool, ['-v', 'error', '-i', path.join(project, '05-speech.wav'), '-ac', '1', '-ar', '16000',
      '-f', 's16le', recording]);
    const picture = await readFile(photo);
    const silent = Buffer.alloc(75 * 16_000 * 2);
    const delayed = Buffer.from(silent);
    (await readFile(recording)).copy(delayed, 61 * 16_000 * 2);
    await Promise.all([writeFile(media, Buffer.concat([Buffer.alloc(picture.length * 60), ...Array(15).fill(picture)])),
      writeFile(lateAudio, wavForSpeech(delayed)), writeFile(silentAudio, wavForSpeech(silent))]);
    const mux = slot ? mediaTool : process.env.FORGE_FULL_VIDEO_FIXTURE_FFMPEG ?? mediaTool;
    const videoOnly = path.join(run, 'picture.mp4');
    const encodedAudio = [path.join(run, 'late.m4a'), path.join(run, 'silent.m4a')];
    const encodedText = [path.join(run, 'late.mp4'), path.join(run, 'alternate.mp4')];
    fixtureTool(mux, ['-v', 'error', '-nostdin', '-f', 'rawvideo', '-pixel_format', 'rgb24',
      '-video_size', '320x240', '-framerate', '1', '-i', media, '-c:v', 'libx264', '-g', '8',
      '-pix_fmt', 'yuv420p', '-threads', '1', videoOnly]);
    for (const [i, wav] of [lateAudio, silentAudio].entries()) {
      fixtureTool(mux, ['-v', 'error', '-nostdin', '-i', wav, '-c:a', 'alac', encodedAudio[i]]);
    }
    for (const [i, srt] of [late, alternate].entries()) {
      fixtureTool(mux, ['-v', 'error', '-nostdin', '-i', srt, '-c:s', 'mov_text', encodedText[i]]);
    }
    fixtureTool(mux, ['-v', 'error', '-nostdin', ...[videoOnly, ...encodedAudio, ...encodedText].flatMap(file => ['-i', file]),
      '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0', '-map', '3:s:0', '-map', '4:s:0',
      '-c', 'copy', movie]);
    const prefixLength = (await stat(movie)).size;
    const padding = 34 * 1024 * 1024;
    const atom = Buffer.alloc(8);
    atom.writeUInt32BE(padding);
    atom.write('free', 4);
    const handle = await open(movie, 'r+');
    try {
      await handle.write(atom, 0, atom.length, prefixLength);
      await handle.truncate(prefixLength + padding);
    } finally { await handle.close(); }
  }
  const { space: { projectId }, revision: initial } = await request({ kind: 'view' });
  let revision = initial;
  const apply = async change => {
    await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } });
    revision++;
  };
  async function portal(name) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: name === 'metadata' ? 'Metadata' : name, position: { x: revision * 270, y: 0 },
      content: { kind: 'portal', typeId: 'forge.' + name, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
    return id;
  }
  const directory = await portal('directory'), targetId = await portal('metadata'), dataset = await portal('dataset');
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId: targetId, portId: 'metadata' }, target: { nodeId: dataset, portId: 'data' } });
  core.close();

  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.project] });
    dialog.showSaveDialog = async (_window, input) => ({ canceled: false,
      filePath: input.title === 'Export video coverage timeline' ? paths.timelineSave : paths.save });
  }, { project, save, timelineSave });
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Open projects' })).toContainText(title);
  await expect(page.locator('.react-flow__node[data-id="' + targetId + '"]')).toContainText('Metadata Inspection');
  const target = { projectId, targetId };
  let analyzed;
  await expect.poll(async () => {
    const reply = await page.evaluate(input => window.forge.project.metadataStatus(input), target);
    analyzed = reply.ok && reply.value.state === 'current' ? reply.value.latest : undefined;
    return analyzed?.itemCount;
  }, { timeout: 45_000 }).toBe(Object.keys(fixture).length + (fullVideo ? 3 : 1));
  const pageFiles = await page.evaluate(input => window.forge.project.metadataFiles(input),
    { ...target, resultId: analyzed.id, offset: 0, limit: 100 });
  make(pageFiles);
  const { files } = pageFiles.value;
  const linkedTable = { projectId, nodeId: dataset };
  const workbook = await page.evaluate(input => window.forge.project.datasetWorkbook(input), linkedTable);
  make(workbook);
  const before = workbook.value;
  assert(before.workbook.sheets.some(sheet => sheet.name === 'Inspection results'));
  const selection = name => {
    const file = files.find(file => file.asset.name === name);
    assert(file, name);
    return { projectId, targetId, resultId: analyzed.id, versionId: file.asset.versionId };
  };
  const reports = {};
  async function scan(name, transcribe = false) {
    const input = { ...selection(name), transcribe, language: 'en' };
    const response = await page.evaluate(value => window.forge.project.metadataIntelligence(value), input);
    make(response);
    assert.equal(response.value.source.versionId, input.versionId);
    assert.equal(response.value.algorithm, 'forge.metadata.intelligence.v1');
    reports[name + (transcribe ? ':speech' : '')] = response.value;
    return response.value;
  }
  const notes = await scan('01-notes.txt');
  assert(notes.categories.some(item => item.label === 'finance' && item.confidence === 'inferred'));
  assert(notes.entities.some(item => item.type === 'email' && item.evidence[0] === 2));
  assert.equal(notes.source.sha256, sourceDigest(fixture['01-notes.txt']));
  make(await page.evaluate(input => window.forge.project.metadataDeep(input), selection('01-notes.txt')));
  make(await page.evaluate(input => window.forge.project.metadataForensic(input), selection('01-notes.txt')));
  assert((await scan('02-related.md')).signals.some(item => item.kind === 'relatedText' && item.sourceVersionId === notes.source.versionId));
  const document = await scan('03-pages.pdf');
  assert(document.units.some(unit => unit.location.page === 1 && unit.method === 'pdfText' && /invoice/i.test(unit.text)));
  assert(document.units.some(unit => unit.location.page === 2 && matchesScanText(unit, 0)), JSON.stringify(document));
  const scanned = await scan('04-scan.png');
  for (const index of scanText.keys()) {
    assert(scanned.units.some(unit => matchesScanText(unit, index) && unit.location.box?.length === 4), JSON.stringify(scanned));
  }
  assert(scanned.signals.some(item => item.kind === 'recordedWorkflow' && item.links[0]?.from === '1'));
  const audio = await scan('05-speech.wav');
  assert(audio.signals.some(item => item.kind === 'audioMeasurements' && item.endMs > 9000 && item.peakDbfs < 0));
  assert(!audio.units.some(unit => unit.method === 'whisperTranscript'));
  const words = await scan('05-speech.wav', true);
  const transcript = words.units.filter(unit => unit.method === 'whisperTranscript');
  assert(transcript.length && transcript.every(unit => unit.location.startMs >= 0 && unit.location.endMs > unit.location.startMs),
    JSON.stringify(words.checks));
  assert.match(transcript.map(unit => unit.text).join(' '), /your country can do for you/i);
  assert(words.signals.some(item => item.kind === 'speechProvenance' && /^[a-f0-9]{64}$/.test(item.responseSha256)));
  const canceled = await page.evaluate(async selection => {
    const scan = window.forge.project.metadataIntelligence({ ...selection, language: 'en', transcribe: true });
    await new Promise(resolve => setTimeout(resolve, 120));
    await window.forge.project.cancelMetadataIntelligence(selection);
    return scan;
  }, selection('05-speech.wav'));
  assert.equal(canceled.error.code, 'SEMANTIC_CANCELED');
  assert.deepEqual((await scan('06-captions.srt')).units.map(unit => unit.location.startMs), [100, 1500]);
  const face = await scan('07-person.png');
  const faceStatus = face.checks.find(item => item.name === 'Face detection')?.status;
  const faceDetected = face.signals.some(item => item.kind === 'faceRegions' && item.boxes.length > 0);
  // The WinRT component may exist but reject creation or detection on the current Windows image.
  if (faceStatus === 'complete') assert(faceDetected, JSON.stringify(face.checks));
  else assert(['unsupported', 'unavailable'].includes(faceStatus) &&
    !face.signals.some(item => item.kind === 'faceRegions'), JSON.stringify(face.checks));
  if (fullVideo) {
    const objects = face.signals.find(item => item.kind === 'objectRegions');
    assert(objects?.detections.some(item => item.label === 'person' && item.box[2] > 0 && item.score >= .35), JSON.stringify(face.checks));
    const queried = await page.evaluate(value => window.forge.project.metadataIntelligence(value), {
      ...selection('07-person.png'), transcribe: false, language: 'en', objectQueries: ['human face', 'helmet'],
    });
    make(queried);
    assert(queried.value.signals.some(item => item.kind === 'openObjectRegions' &&
      item.detections.some(found => found.label === 'human face' && found.score >= .1)), JSON.stringify(queried.value.checks));
    reports['07-person.png:open-vocabulary'] = queried.value;
  }
  assert((await scan('08-vector.svg')).units.some(unit => /server protocol/i.test(unit.text) && unit.method === 'svgText'));
  const large = await scan('09-large.txt');
  assert.equal(large.source.status, 'limit');
  assert.deepEqual(large.units.map(unit => [unit.location.line, unit.text]), [[2, 'Readable text after the oversized line.']]);
  assert((await scan('10-data.json')).entities.some(item => item.value === '2026-12-15'));
  assert.equal((await scan('11-unknown.bin')).source.status, 'unsupported');
  assert.equal((await scan('12-broken.pdf')).checks.find(item => item.name === 'PDF pages').status, 'unreadable');
  const video = await scan('13-video.mp4');
  assert(video.units.some(unit => unit.method === 'subtitles' && unit.location.track === 1 && /meeting agenda/i.test(unit.text)));
  assert(video.units.some(unit => unit.location.timeMs === 0 && matchesScanText(unit, 0)));
  assert((await scan('14-word.docx')).units.some(unit => unit.method === 'docxText' && /secure protocol/.test(unit.text)));
  assert((await scan('15-sheet.xlsx')).units.some(unit => unit.method === 'spreadsheetCells' &&
    unit.location.row === 1 && unit.location.sheet === 'Example' && /2026-12-15/.test(unit.text)));
  const stale = await page.evaluate(input => window.forge.project.metadataIntelligence(input), {
    ...selection('01-notes.txt'), resultId: randomUUID(), transcribe: false, language: 'auto',
  });
  assert.equal(stale.error.code, 'SOURCE_CHANGED');

  const card = page.locator('.react-flow__node[data-id="' + targetId + '"]');
  await openSpaceNode(page, card);
  const inspector = page.getByRole('region', { name: 'Selected file fields' });
  await inspector.getByRole('button', { name: 'Intelligence', exact: true }).click();
  const panel = inspector.getByRole('region', { name: 'Intelligence analysis' });
  await expect(panel.getByRole('button', { name: 'Analyze again' })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Inferred topics' })).toBeVisible({ timeout: 20_000 });
  await panel.getByRole('button', { name: 'Show evidence 2' }).first().click();
  await expect(panel.getByRole('listitem').filter({ hasText: 'File text · Line 2' })).toContainText('finance@example.test');
  await panel.getByRole('button', { name: 'Export content analysis summary' }).click();
  await expect(panel.getByRole('status')).toHaveText('Content analysis summary exported.');
  const json = JSON.parse(await readFile(save, 'utf8'));
  assert.equal(json.kind, 'intelligence');
  assert(json.counts.some(([name, value]) => name === 'contentUnits' && value > 0));
  assert(!JSON.stringify(json).includes(notes.source.sha256) && !JSON.stringify(json).includes('finance@example.test'));
  if (fullVideo) {
    await page.getByRole('button', { name: '16-full-video.mp4', exact: true }).click();
    if (!await panel.isVisible()) await inspector.getByRole('button', { name: 'Intelligence', exact: true }).click();
    await panel.getByRole('checkbox', { name: 'Transcribe audio locally with Whisper' }).check();
    await panel.getByLabel('Full video speech language').selectOption('en');
    await panel.getByRole('button', { name: 'Analyze full video', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText(/Analyzing|Verifying/u);
    await expect(panel.getByRole('region', { name: 'Full video timeline' })).toBeVisible({ timeout: 300_000 });
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await openSpaceNode(page, card);
    await page.getByRole('button', { name: '16-full-video.mp4', exact: true }).click();
    if (!await panel.isVisible()) await inspector.getByRole('button', { name: 'Intelligence', exact: true }).click();
    await expect(panel.getByRole('region', { name: 'Full video timeline' })).toBeVisible();
    await panel.getByRole('button', { name: 'Export video coverage timeline', exact: true }).click();
    await expect(panel.getByRole('status')).toHaveText('Video coverage exported.');
    const publicTimeline = await readFile(timelineSave, 'utf8');
    const publicRecords = publicTimeline.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(publicRecords[0].schemaVersion, 1);
    assert.equal(publicRecords.filter(item => item.type === 'frame').length, 75);
    assert(publicRecords.some(item => item.type === 'textObservation'));
    assert(!publicRecords.some(item => item.text || item.objects || item.regions || item.responseSha256 || item.sha256 || item.versionId));
    assert.doesNotMatch(publicTimeline, /what your country can do|finance@example\.test|\bperson\b/iu);
    const work = path.join(profile, 'privacy-work-v1');
    const candidates = (await readdir(work)).filter(name => name.startsWith('work-'));
    const privateTimelines = await Promise.all(candidates.map(name => readFile(path.join(work, name, 'payload', 'timeline.jsonl'), 'utf8')
      .catch(error => { if (error.code !== 'ENOENT') throw error; })));
    const privateTimeline = privateTimelines.find(text => text?.includes('what your country can do'));
    assert(privateTimeline);
    const records = privateTimeline.trim().split('\n').map(line => JSON.parse(line));
    const header = records[0], summary = records.at(-1);
    assert(header.bytes > 32 * 1024 * 1024 && header.durationMs >= 75_000 && header.visualMode === 'everyFrame');
    assert.equal(summary.speechLimitMs, null);
    assert.equal(header.sha256, sourceDigest(await readFile(path.join(project, '16-full-video.mp4'))));
    const frames = records.filter(item => item.type === 'frame');
    assert.equal(frames.length, 75);
    assert(!frames.filter(item => item.timeMs < 55_000).some(item => item.objects?.length), 'the opening black frames are negative controls');
    assert(frames.some(item => item.timeMs >= 69_000 && item.objects?.some(object => object.label === 'person')));
    assert.equal(summary.tracks.filter(track => track.kind === 'audio' && track.lastMs >= 74_000).length, 2);
    assert(summary.tracks.filter(track => track.kind === 'audio').every(({ speech }) => speech.status === 'complete'
      && speech.asrMs + speech.silenceMs === speech.decodedMs && speech.skippedLimitMs === 0));
    assert.equal(records.filter(item => item.type === 'text' && item.method === 'subtitles' && item.startMs >= 68_000).length, 2);
    const lateSpeech = records.filter(item => item.type === 'text' && item.method === 'whisperTranscript' && item.startMs >= 60_000);
    assert.match(lateSpeech.map(item => item.text).join(' '), /what your country can do for you/i);
    assert.equal(summary.status, 'complete', JSON.stringify(summary));
    reports['16-full-video.mp4'] = { source: header, timeline: summary };
    await page.getByRole('button', { name: '17-c2pa.jpg', exact: true }).click();
    await inspector.getByRole('button', { name: 'Forensic', exact: true }).click();
    const forensic = inspector.getByRole('region', { name: 'Forensic analysis' });
    await expect(forensic.locator('summary').filter({ hasText: 'C2PA cryptographic validation' })).toContainText('Valid asset binding, signer untrusted', { timeout: 25_000 });
  }
  const actual = await page.evaluate(input => window.forge.project.datasetWorkbook(input), linkedTable);
  make(actual);
  assert.notEqual(actual.value.sourceRevision, before.sourceRevision);
  const sheet = actual.value.workbook.sheets.find(item => item.name === 'Inspection results');
  assert(sheet.rows.some(({ cells }) => cells[1] === 'Deep' && cells[2] === 'Readers reported'));
  assert(sheet.rows.some(({ cells }) => cells[1] === 'Forensic' && cells[2] === 'Forensic findings'));
  assert(sheet.rows.some(({ cells }) => cells[1] === 'Intelligence' && cells[2] === 'Content units'));
  assert(!JSON.stringify(sheet).includes(notes.source.sha256) && !JSON.stringify(sheet).includes('finance@example.test'));
  if (fullVideo) assert(sheet.rows.some(({ cells }) => cells[1] === 'Intelligence' && cells[2] === 'Timeline tracks'));
  await app.close();
  app = undefined;
  const discarded = await Promise.all((await readdir(path.join(profile, 'privacy-work-v1'))).filter(name => name.startsWith('work-'))
    .map(name => readFile(path.join(profile, 'privacy-work-v1', name, 'payload', 'timeline.jsonl')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    })));
  assert(!discarded.some(Boolean));
  await writeFile(path.join(run, 'reports.json'), JSON.stringify(reports, null, 2));
  console.log(JSON.stringify({ outcome: 'PASS', run, scenarios: Object.keys(reports), publishedReports: true, speech: 'real whisper.cpp', ocrLanguage, faceDetected }));
} catch (error) {
  if (app) {
    const page = await app.firstWindow().catch(() => undefined);
    if (page) await writeFile(path.join(run, 'failure.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  }
  console.error('Intelligence Windows Desktop evidence', run);
  throw error;
} finally {
  core.close();
  await app?.close().catch(() => {});
  speech?.kill();
}
