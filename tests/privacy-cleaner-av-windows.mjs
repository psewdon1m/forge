import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { CoreClient } from '../apps/desktop/core-client.mjs';
import { chromeCommand } from './chrome-command.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const ffmpeg = process.env.FORGE_MEDIA_FFMPEG;
const ffprobe = process.env.FORGE_METADATA_FFPROBE;
assert(ffmpeg && ffprobe, 'Use the active dev FFmpeg and FFprobe');
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-cleaner-av-'));
const title = 'Verified audio and video';
const project = path.join(run, title);
const core = new CoreClient(executable);
const secret = 'PRIVATE_AUDIO_VIDEO_CONTACT';
const oldPolicy = { requireVerification: true, policyId: 'privacy.verified-artifacts.v1',
  policyDigest: '2a263b442f5d77f0541e755c6308774a54d764c650ec5b3dad8a65a479f841a9' };
const policy = { requireVerification: true, policyId: 'privacy.verified-media.v1',
  policyDigest: 'fe7c009b5cf59fcf24d10f8393f4e770c3b20351f25ed3e468204d471c78025c' };
let revision;
let app;

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value));
function u32le(n) { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(n); return bytes; }
function u64le(n) { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(n)); return bytes; }
function tool(program, args, options = {}) {
  const result = spawnSync(program, args, { timeout: 30_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}
const convert = (...args) => tool(ffmpeg, ['-v', 'error', '-nostdin', ...args]);
const probe = filename => JSON.parse(tool(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-show_chapters', '-of', 'json', filename]));
const decodeAudio = filename => convert('-i', filename, '-map', '0:a:0', '-c:a', 'pcm_s32le', '-f', 's32le', 'pipe:1');
function frameRows(filename) {
  return convert('-i', filename, '-map', '0:v:0', '-c:v', 'rawvideo', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough',
    '-enc_time_base', '1/1000', '-f', 'framehash', '-hash', 'sha256', 'pipe:1').toString().split(/\r?\n/u)
    .filter(line => line.startsWith('0,')).map(line => line.split(',').map(field => field.trim()));
}
function waveChunk(name, bytes, padding = 0) {
  return Buffer.concat([Buffer.from(name), u32le(bytes.length), bytes, ...(bytes.length % 2 ? [Buffer.from([padding])] : [])]);
}
function elements(bytes, start = 0, end = bytes.length) {
  const fields = [];
  let offset = start;
  while (offset < end) {
    const idWidth = Math.clz32(bytes[offset]) - 23;
    assert(idWidth > 0 && idWidth <= 4);
    const id = bytes.readUIntBE(offset, idWidth);
    const position = offset;
    offset += idWidth;
    const sizeWidth = Math.clz32(bytes[offset]) - 23;
    assert(sizeWidth > 0 && sizeWidth <= 6);
    const length = bytes.readUIntBE(offset, sizeWidth) - 2 ** (7 * sizeWidth);
    offset += sizeWidth;
    assert(offset + length <= end);
    fields.push({ id, position, start: offset, end: offset + length });
    offset += length;
  }
  return fields;
}
function withSecretWave() {
  const format = Buffer.from([1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x40, 0x1f, 0, 0, 1, 0, 8, 0]);
  const samples = Buffer.from(Array.from({ length: 1601 }, (_, i) => 128 + Math.round(60 * Math.sin(i / 7))));
  const tags = waveChunk('LIST', Buffer.concat([Buffer.from('INFO'), waveChunk('IART', Buffer.from(secret))]));
  const chunks = Buffer.concat([Buffer.from('WAVE'), waveChunk('fmt ', format), tags, waveChunk('data', samples, 189)]);
  return { samples, bytes: Buffer.concat([Buffer.from('RIFF'), u32le(chunks.length), chunks, Buffer.from(secret)]) };
}
async function request(command) {
  const reply = await core.request(command);
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
}
async function apply(change) {
  revision = (await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } })).revision;
}
async function portal(type, label, x, y, payload = {}) {
  const id = randomUUID();
  await apply({ kind: 'add', node: { id, label, position: { x, y }, content: {
    kind: 'portal', typeId: 'forge.' + type, schemaVersion: 1, plainId: randomUUID(), payload: JSON.stringify(payload),
  } } });
  return id;
}
async function wire(nodeId, portId, target, input) {
  await apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: target, portId: input } });
}
async function graph(folder, label, mode, y, selected) {
  const directory = await portal('directory', `${label} inputs`, -360, y, { folder: [folder] });
  const cleaner = await portal('metadata-cleaner', `${label} Cleaner`, 0, y, { config: { cleanerOptionsSchemaVersion: 2, mode } });
  const saver = await portal('saver', `${label} Saver`, 370, y, { config: { ...selected, folder: `released-${label}` } });
  const dataset = await portal('dataset', `${label} report`, 720, y);
  await mkdir(path.join(project, `released-${label}`));
  await wire(directory, 'files', cleaner, 'files');
  await wire(cleaner, 'files', saver, 'files');
  await wire(cleaner, 'signal', saver, 'trigger');
  await wire(cleaner, 'data', dataset, 'data');
  return { cleaner, saver, dataset };
}
async function clean(graph, label) {
  const result = await request({ kind: 'runMetadataCleaner', targetId: graph.cleaner, operationId: randomUUID() });
  const report = await request({ kind: 'datasetWorkbook', nodeId: graph.dataset });
  await writeFile(path.join(run, `${label}-report.json`), JSON.stringify({ result, report }, null, 2));
  assert(!JSON.stringify(report).includes(secret));
  return result;
}

try {
  await request({ kind: 'createIn', parent: run, title });
  revision = (await request({ kind: 'view' })).revision;
  for (const folder of ['good', 'extra', 'timecode', 'direct']) await mkdir(path.join(project, folder));
  const file = (dir, name) => path.join(project, dir, name);
  const wave = withSecretWave();
  await writeFile(file('good', '01-meta.wav'), wave.bytes);
  const cover = path.join(root, 'tests', 'fixtures', 'forge-test-grid.png');
  convert('-f', 'lavfi', '-i', 'sine=sample_rate=44100:duration=0.4', '-i', cover,
    '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-c:v', 'png', '-threads:v', '1', '-disposition:v', 'attached_pic',
    '-metadata', `artist=${secret}`, file('good', '02-covered.mp3'));
  convert('-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=0.4', '-sample_fmt', 's32', '-c:a', 'flac', '-metadata', `artist=${secret}`, file('good', '03-audio.flac'));
  convert('-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=0.4', '-c:a', 'aac', '-metadata', `artist=${secret}`, file('good', '04-audio.m4a'));
  convert('-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=0.4', '-c:a', 'aac', file('good', '05-audio.aac'));
  const sourceVideo = file('good', '06-picture.mp4');
  convert('-f', 'lavfi', '-i', 'testsrc2=s=64x40:r=30000/1001:d=0.8', '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=0.8',
    '-c:v', 'libx264', '-c:a', 'aac', '-metadata', `title=${secret}`, sourceVideo);
  const sourceTimecode = file('timecode', '01-picture.mp4');
  convert('-i', sourceVideo, '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-timecode', '00:00:13:00', '-write_tmcd', '1', sourceTimecode);
  assert(probe(sourceTimecode).streams.some(stream => stream.codec_type === 'data' && stream.codec_tag_string === 'tmcd'));
  const unknown = file('extra', '02-unknown-data.mp4');
  const unknownTrack = await readFile(sourceTimecode);
  for (let offset = unknownTrack.indexOf('tmcd'); offset >= 0; offset = unknownTrack.indexOf('tmcd', offset + 4)) {
    unknownTrack.write('gpmd', offset, 'ascii');
  }
  await writeFile(unknown, unknownTrack);
  assert(probe(unknown).streams.some(stream => stream.codec_type === 'data' && stream.codec_tag_string === 'gpmd'));
  await copyFile(file('good', '01-meta.wav'), file('extra', '01-safe.wav'));
  convert('-i', sourceVideo, '-map', '0:v:0', '-map', '0:a:0', '-map', '0:a:0', '-c', 'copy', file('extra', '03-two-audio.mp4'));
  convert('-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=0.8', '-af', "aselect='lt(t,0.2)+gte(t,0.5)'",
    '-c:a', 'aac', file('extra', '04-gapped-audio.m4a'));

  const good = await graph('good', 'Good', 'safe', 0, oldPolicy);
  const inspection = await portal('metadata', 'Verified media inspection', 1090, 0);
  await wire(good.cleaner, 'files', inspection, 'files');
  const safe = await graph('timecode', 'TimecodeSafe', 'safe', 280, policy);
  const full = await graph('timecode', 'TimecodeStrict', 'uncompromising', 560, policy);
  const partial = await graph('extra', 'Partial', 'uncompromising', 840, policy);
  const sourceNames = (await readdir(path.join(project, 'good'))).sort();
  const originalHashes = await Promise.all(sourceNames.map(async name => sha(await readFile(file('good', name)))));
  const result = await clean(good, 'safe');
  assert.deepEqual([result.cleaned, result.failed], [6, 0], `See ${run}`);
  const safeReport = await readFile(path.join(run, 'safe-report.json'), 'utf8');
  assert.match(safeReport, /Audio and video reconstruction/u);
  assert.doesNotMatch(safeReport, /privacy\.strict-av\.v1/u);
  assert.match(safeReport, /Complete for the verified media profile/u);
  const publish = (graph, folder) => core.request({ kind: 'publishVerifiedExport', targetId: graph.saver,
    baseRevision: revision, operationId: randomUUID(), destination: path.join(project, folder) });
  const prior = await publish(good, 'direct');
  assert.equal(prior.error?.code, 'RELEASE_GATE_REJECTED');
  assert.match(prior.error.message, /audio and video/);
  await apply({ kind: 'editWorkflow', id: good.saver, config: { ...policy, folder: 'released-Good' } });
  const direct = await publish(good, 'direct');
  assert.equal(direct.value, 6, JSON.stringify(direct.error));
  assert.equal((await clean(safe, 'timecode-safe')).failed, 1);
  const strict = await clean(full, 'timecode-strict');
  assert.equal(strict.cleaned, 1, `See ${run}`);
  assert.equal((await publish(full, 'released-TimecodeStrict')).value, 1);
  const partialResult = await clean(partial, 'partial');
  assert.deepEqual([partialResult.cleaned, partialResult.failed], [1, 3]);
  assert.equal((await publish(partial, 'released-Partial')).error?.code, 'RELEASE_GATE_REJECTED');
  const partialReport = await readFile(path.join(run, 'partial-report.json'), 'utf8');
  assert.match(partialReport, /CLEAN_AV_TRACK_POLICY/u);
  assert.match(partialReport, /CLEAN_AV_TIMELINE/u);

  const directDir = path.join(project, 'direct', 'publication');
  const names = ['file-0001.wav', 'file-0002.wav', 'file-0003.wav', 'file-0004.wav', 'file-0005.wav', 'file-0006.mkv'];
  assert.deepEqual((await readdir(directDir)).sort(), names);
  const native = await readFile(path.join(directDir, names[0]));
  assert.equal(native.length, 44 + wave.samples.length + 1);
  assert.deepEqual(native.subarray(44, -1), wave.samples);
  assert.equal(native.at(-1), 0);
  for (const [index, output] of names.entries()) {
    const filename = path.join(directDir, output);
    const info = probe(filename);
    assert(!JSON.stringify(info).includes(secret));
    assert.equal(info.chapters.length, 0);
    assert.deepEqual(info.streams.map(stream => stream.codec_name), index === 0 ? ['pcm_u8'] : index === 5 ? ['ffv1', 'pcm_s32le'] : ['pcm_s32le']);
    const original = file('good', sourceNames[index]);
    assert.deepEqual(decodeAudio(filename), decodeAudio(original), output);
  }
  const video = path.join(directDir, names[5]);
  const frames = frameRows(video);
  assert(frames.length >= 20);
  assert.deepEqual(frames, frameRows(sourceVideo));
  const strictVideo = path.join(project, 'released-TimecodeStrict', 'publication', 'file-0001.mkv');
  assert.deepEqual(frameRows(strictVideo), frames);
  assert.equal(probe(strictVideo).streams.filter(stream => stream.codec_type === 'data').length, 0);
  assert.deepEqual(await Promise.all(sourceNames.map(async name => sha(await readFile(file('good', name))))), originalHashes);

  const plan = json({ format: 'wave', pcm: { rate: 8000, channels: 1, bits: 8 }, sample_sha256: sha(wave.samples) });
  function worker(bytes, expected = plan, args = []) {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(expected.length);
    return spawnSync(executable, ['--verify-privacy-av', ...args], {
      input: Buffer.concat([header, expected, bytes]), windowsHide: true, timeout: 30_000,
    });
  }
  assert.equal(worker(native).status, 0);
  const bad = Buffer.from(native);
  bad[50] ^= 1;
  assert.notEqual(worker(bad).status, 0);
  bad.set(native);
  bad[bad.length - 1] = 1;
  assert.notEqual(worker(bad).status, 0);
  assert.notEqual(worker(Buffer.concat([native, Buffer.from(secret)])).status, 0);

  const movie = await readFile(video);
  const scan = await request({ kind: 'runMetadata', request: { targetId: inspection, baseRevision: revision, operationId: randomUUID() } });
  const inspected = await request({ kind: 'metadataFiles', targetId: inspection, resultId: scan.id, offset: 0, limit: 10 });
  const inspectedMovie = inspected.files.find(file => file.asset.sha256 === sha(movie));
  assert(inspectedMovie, 'Inspection bound to the exact published video');
  const selection = { kind: 'metadataPreview', targetId: inspection, resultId: scan.id, versionId: inspectedMovie.asset.versionId };
  const preview = await request(selection);
  assert.equal(preview?.kind, 'image');
  const rgb = args => convert(...args, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1');
  const expected = rgb(['-i', video, '-map', '0:v']);
  const decoded = tool(ffmpeg, ['-v', 'error', '-f', 'png_pipe', '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
    { input: Buffer.from(preview.png) });
  assert.equal(decoded.length, 64 * 40 * 3);
  assert.deepEqual(decoded, expected);
  assert.equal(await request({ ...selection, embedded: true }), null);
  console.log('Metadata Inspection read and rendered the verified MKV snapshot. Its decoded first frame matches the published result.');
  const segment = elements(movie).find(element => element.id === 0x18538067);
  const children = elements(movie, segment.start, segment.end);
  const tracks = children.find(item => item.id === 0x1654ae6b);
  const cluster = children.find(item => item.id === 0x1f43b675);
  const frameProof = Buffer.concat(frames.map(([, , pts, dur, size, digest]) =>
    Buffer.concat([u64le(pts), u64le(dur), u64le(size), Buffer.from(digest)])));
  const sound = decodeAudio(sourceVideo);
  const pcmProof = [];
  for (let offset = 0; offset < sound.length; offset += 4096) {
    const samples = sound.subarray(offset, offset + 4096);
    pcmProof.push(u64le(samples.length), Buffer.from(sha(samples)));
  }
  const planVideo = {
    format: 'video', track_sha256: sha(movie.subarray(tracks.start, tracks.end)), artifact_sha256: sha(movie),
    visual: { width: 64, height: 40, matrix: null, range: 1, transfer: null, primaries: null, chromaHorizontal: 1, chromaVertical: 2 },
    picture: { count: frames.length, startMs: Number(frames[0][2]), endMs: Number(frames.at(-1)[2]) + Number(frames.at(-1)[3]), sha256: sha(frameProof) },
    audio: [{ rate: 48000, channels: 1, bits: 32 }, { count: sound.length / 4, startMs: 0,
      endMs: Math.ceil(sound.length * 1000 / 4 / 48000), sha256: sha(Buffer.concat(pcmProof)) }],
  };
  assert.equal(worker(movie, json(planVideo), [ffmpeg]).status, 0);
  const fakeTag = Buffer.from(movie);
  fakeTag.writeUInt32BE(0x1254c367, cluster.position);
  assert.notEqual(worker(fakeTag, json({ ...planVideo, artifact_sha256: sha(fakeTag) }), [ffmpeg]).status, 0);
  const pcmBlock = elements(movie, cluster.start, cluster.end).find(item => item.id === 0xa3 && movie[item.start] === 0x82);
  const modifiedSamples = Buffer.from(movie);
  modifiedSamples[pcmBlock.start + 4] ^= 0x80;
  assert.notEqual(worker(modifiedSamples, json({ ...planVideo, artifact_sha256: sha(modifiedSamples) }), [ffmpeg]).status, 0);

  await apply({ kind: 'editWorkflow', id: good.saver, config: { ...oldPolicy, folder: 'released-Good' } });
  core.close();
  app = await _electron.launch({ executablePath: electron, args: [root], env: { ...process.env,
    FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile') } });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  await chromeCommand(page, 'File', 'Projects');
  await page.getByRole('button', { name: 'Open project', exact: true }).click();
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  await page.locator(`.react-flow__node[data-id="${good.saver}"]`).getByLabel('Verified formats').selectOption('media');
  await expect.poll(() => page.evaluate(async id => {
    const reply = await window.forge.project.view();
    return JSON.parse(reply.value.space.nodes.find(node => node.id === id).content.payload).config.policyId;
  }, good.saver)).toBe(policy.policyId);
  const runInDesktop = target => page.evaluate(async target => {
    const api = window.forge.project;
    const { space } = (await api.view()).value;
    return api.runWorkflow({ projectId: space.projectId, nodeId: target });
  }, target);
  const desktop = await runInDesktop(good.cleaner);
  assert.equal(desktop.value?.failed, 0, JSON.stringify(desktop));
  const desktopDir = path.join(project, 'released-Good', 'publication');
  await expect.poll(() => readdir(desktopDir).catch(() => []), { timeout: 45_000 }).toEqual(names);
  for (const name of names) assert.deepEqual(await readFile(path.join(desktopDir, name)), await readFile(path.join(directDir, name)));
  assert.equal((await runInDesktop(partial.cleaner)).value?.failed, 1);
  await expect(page.locator(`.react-flow__node[data-id="${partial.cleaner}"]`).getByRole('alert'))
    .toContainText('1 of 4 files cleaned');
  await assert.rejects(readdir(path.join(project, 'released-Partial', 'publication')), { code: 'ENOENT' });
  console.log(JSON.stringify({ outcome: 'PASS', run, published: 7, exactVideoFrames: frames.length,
    exactDecodedAudio: true, coveredAudio: true, safeTimecodeBlocked: true, strictTimecodeExcluded: true,
    unknownDataAndMultipleAudioBlocked: true, audioGapBlocked: true, partialPublishAndSignalBlocked: true, oldPolicyBlocked: true, desktopPolicyAndSignal: true,
    waveMutationsRejected: 3, matroskaMutationsRejected: 2, originalBytesIntact: true }));
} finally {
  core.close();
  await app?.close();
}
