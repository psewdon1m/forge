import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { openAudioScopeSource } from '../apps/desktop/audio-scope-analysis.mjs';
import { chromeCommand, expectNoticeDetail, openSpaceNode } from './chrome-command.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = path.join(root, '.local', 'qualification');
await mkdir(tmp, { recursive: true });
const run = await mkdtemp(path.join(tmp, 'media-playback-'));
const wav = path.join(run, 'Broadcast stereo.wav');
const compressed = path.join(run, 'Compressed WAV.wav');
const movie = path.join(run, 'With sound.mp4');
const silent = path.join(run, 'Silent video.mp4');
const mp3 = path.join(run, 'Seek reference.mp3');
const rate = 24000;
const duration = 8;
const ancillary = 128 * 1024;
const samples = duration * rate;
const data = 52 + ancillary;
const bytes = Buffer.alloc(data + samples * 8);
bytes.write('RIFF', 0);
bytes.writeUInt32LE(bytes.length - 8, 4);
bytes.write('WAVEfmt ', 8);
bytes.writeUInt32LE(16, 16);
bytes.writeUInt16LE(3, 20);
bytes.writeUInt16LE(2, 22);
bytes.writeUInt32LE(rate, 24);
bytes.writeUInt32LE(rate * 8, 28);
bytes.writeUInt16LE(8, 32);
bytes.writeUInt16LE(32, 34);
bytes.write('JUNK', 36);
bytes.writeUInt32LE(ancillary, 40);
bytes.write('data', data - 8);
bytes.writeUInt32LE(samples * 8, data - 4);
for (let i = 0; i < samples; i++) {
  const amplitude = .42 + .28 * Math.sin(i / rate * Math.PI);
  const sample = i === rate * 2.25 ? 1.1 : amplitude * Math.sin(2 * Math.PI * (i < 2 * rate ? 200 : 440) * i / rate);
  bytes.writeFloatLE(sample, data + i * 8);
  bytes.writeFloatLE(-sample, data + i * 8 + 4);
}
await writeFile(wav, bytes);
function ffmpeg(args) {
  return execFileSync(process.env.FORGE_MEDIA_FFMPEG ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args],
    { windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
}
ffmpeg(['-i', wav, '-c:a', 'adpcm_ima_wav', compressed]);
ffmpeg(['-i', wav, '-c:a', 'libmp3lame', '-q:a', '2', mp3]);
const picture = ['-f', 'lavfi', '-i', 'testsrc2=s=96x64:r=24:d=' + duration];
ffmpeg([...picture, '-i', wav, '-c:v', 'libx264', '-c:a', 'aac', movie]);
ffmpeg([...picture, '-c:v', 'libx264', silent]);

for (const [file, format] of [[wav, 'wav'], [mp3, 'mp3'], [movie, 'mp4']]) {
  const source = await openAudioScopeSource({ file, directory: run }, format);
  const reference = ffmpeg(['-i', file, '-map', '0:a:0', '-af', 'aresample=' + rate + ':async=1:first_pts=0',
    '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1']);
  const segment = await source.samplesAt(2);
  const offset = segment.firstSample * segment.channels * 4;
  const pcm = Buffer.from(segment.samples, 'base64');
  assert.deepEqual(pcm.subarray(0, 8192), reference.subarray(offset, offset + 8192), format + ' seek samples');
  if (format === 'wav') assert.equal(pcm.readFloatLE((rate * 2.25 - segment.firstSample) * 8), Math.fround(1.1));
}

const app = await _electron.launch({ executablePath: electron, args: [root], env: {
  ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
} });
try {
  const page = await app.firstWindow();
  const window = await app.browserWindow(page);
  await window.evaluate(window => { window.webContents.setBackgroundThrottling(false); window.show(); });
  await window.dispose();
  await app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
  }, [wav, compressed, movie, silent, mp3]);
  const button = (area, label) => area.getByRole('button', { name: label, exact: true });
  const node = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const view = async () => {
    const reply = await page.evaluate(() => window.forge.project.view());
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value.space;
  };
  await page.locator('.add-project').click();
  await button(page, 'Import files').click();
  await expectNoticeDetail(page, 'Import', 'success', 'Imported 5 of 5 files');
  await chromeCommand(page, 'Add object', 'Add Oscilloscope');
  await chromeCommand(page, 'Add object', 'Add Frequency Spectrum');
  await chromeCommand(page, 'Add object', 'Add Spectrogram');
  await chromeCommand(page, 'Add object', 'Add Audio Waveform');
  await chromeCommand(page, 'Add object', 'Add Histogram');
  const space = await view();
  const find = name => space.nodes.find(item => item.content.asset?.name === name)?.id;
  const scope = type => space.nodes.find(item => item.content.typeId === 'forge.' + type)?.id;
  const audioId = find(path.basename(wav));
  const compressedId = find(path.basename(compressed));
  const mp3Id = find(path.basename(mp3));
  const movieId = find(path.basename(movie));
  const silentId = find(path.basename(silent));
  const oscilloscopeId = scope('oscilloscope');
  const spectrumId = scope('frequency-spectrum');
  const spectrogramId = scope('spectrogram');
  const waveformId = scope('audio-waveform');
  const histogramId = scope('histogram');
  assert.ok(audioId && compressedId && mp3Id && movieId && silentId && oscilloscopeId && spectrumId && spectrogramId && waveformId && histogramId);
  await button(page, 'Fit all').click();
  const mp3Preview = node(mp3Id).getByRole('region', { name: 'Audio preview' });
  await expect(button(mp3Preview, 'Play audio')).toBeEnabled();
  await chromeCommand(page, 'File', 'Settings');
  await expect(mp3Preview).toHaveCount(0);
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = () => new Promise(resolve => { globalThis.cancelFolderPicker = () => resolve({ canceled: true }); });
  });
  const mp3Selection = { projectId: space.projectId, nodeId: mp3Id,
    versionId: space.nodes.find(item => item.id === mp3Id).content.asset.versionId };
  await page.evaluate(() => { void window.forge.project.changeProjectLocation(false); });
  await expect.poll(() => app.evaluate(() => typeof globalThis.cancelFolderPicker)).toBe('function');
  try {
    await button(page, 'Back to Space').click();
    await expect(button(mp3Preview, 'Play audio')).toBeDisabled();
    const blocked = await page.evaluate(input => window.forge.project.viewerAsset(input), mp3Selection);
    assert.equal(blocked.error?.code, 'PROJECT_BUSY');
  } finally {
    await app.evaluate(() => { globalThis.cancelFolderPicker(); });
  }
  await expect(button(mp3Preview, 'Play audio')).toBeEnabled({ timeout: 10_000 });
  await expect(mp3Preview.getByRole('alert')).toHaveCount(0);
  await expect(mp3Preview.getByRole('slider', { name: 'Seek audio' })).toBeEnabled();
  await expect(node(movieId).getByRole('slider', { name: 'Seek video' })).toBeEnabled();
  const concurrent = await page.evaluate(async selection => {
    const api = window.forge.project;
    const replies = await Promise.all(Array.from({ length: 12 }, () => api.viewerAsset(selection)));
    await Promise.all(replies.filter(reply => reply.ok).map(reply => api.videoRelease(reply.value.src)));
    return replies.filter(reply => !reply.ok).map(reply => reply.error.code);
  }, mp3Selection);
  assert.deepEqual(concurrent, [], 'Concurrent media opens wait for Core capacity');
  await chromeCommand(page, 'View', 'Data Links…');
  const links = page.getByRole('region', { name: 'Data Links' });
  for (const [from, to] of [[audioId, oscilloscopeId], [audioId, spectrumId],
    [audioId, spectrogramId], [audioId, waveformId], [movieId, histogramId]]) {
    const input = node(to).locator('.space-port.target');
    const end = await input.boundingBox();
    assert.ok(end);
    assert(Math.abs(end.width - end.height) < .2, 'Mandatory port has a square connection target');
    const marker = input.locator('.space-port-circle');
    await expect(marker.locator('circle')).toBeVisible();
    await expect(marker).toHaveCSS('width', '10px');
    await expect(marker).toHaveCSS('height', '10px');
    const unconnected = await marker.evaluate(element => getComputedStyle(element).fill);
    await expect(input).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await links.getByLabel('Source port').selectOption(from + ':file');
    await links.getByLabel('Target port').selectOption(to + ':' + await input.getAttribute('data-handleid'));
    await button(links, 'Connect').click();
    await expect(input).toHaveAttribute('data-connected', 'true');
    await expect(marker).not.toHaveCSS('fill', unconnected);
  }
  await button(links, 'Close links').click();
  const source = node(audioId);
  const waveform = source.getByRole('img', { name: 'Audio waveform', exact: true });
  await expect(waveform).toBeVisible({ timeout: 20_000 });
  const previewHeight = await waveform.evaluate(element => element.clientHeight);
  assert((await waveform.locator('path').evaluate(element => element.getBBox().height)) > 80,
    'The stereo waveform remains visible even with opposite channel polarity');
  await expect(node(movieId).getByRole('img', { name: 'Audio waveform' })).toBeVisible({ timeout: 20_000 });
  await expect(node(silentId).getByRole('slider', { name: 'Seek video' })).toBeEnabled();
  await expect(node(silentId).getByRole('img', { name: 'Audio waveform' })).toHaveCount(0);

  for (const [id, title] of [[spectrumId, 'Frequency Spectrum'], [spectrogramId, 'Spectrogram'], [waveformId, 'Audio Waveform']]) {
    await expect(node(id).getByRole('img', { name: title + ' plot' })).toHaveAttribute('data-ready', 'true');
  }
  const plot = node(oscilloscopeId).getByRole('img', { name: 'Oscilloscope plot' });
  await expect(plot).toHaveAttribute('data-ready', 'true');
  await expect(button(source, 'Play audio')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await button(source, 'Play audio').dispatchEvent('click');
  await expect(button(source, 'Pause audio')).toBeVisible();
  const element = await source.locator('audio').elementHandle();
  assert.ok(element);
  await expect.poll(() => element.evaluate(audio => audio.currentTime)).toBeGreaterThan(.1);
  const samplesSeen = await plot.evaluate(async canvas => {
    const traces = new Set();
    const start = performance.now();
    while (performance.now() - start < 700) {
      traces.add(canvas.toDataURL());
      await new Promise(resolve => setTimeout(resolve, 38));
    }
    return traces.size;
  });
  const caption = await node(oscilloscopeId).locator('.audio-scope-details').innerText();
  const playerTime = await element.evaluate(audio => audio.currentTime);
  assert(samplesSeen >= 10, 'Expected at least 10 different traces in 700 ms; got ' + samplesSeen + ' (' + caption + ', player at ' + playerTime + ')');
  for (const id of [spectrogramId, waveformId]) {
    const playhead = node(id).locator('.audio-scope-playhead span');
    const before = await playhead.getAttribute('style');
    await expect(playhead).not.toHaveAttribute('style', before);
  }
  await openSpaceNode(page, node(oscilloscopeId));
  const analysis = page.locator('.audio-scope-expanded');
  await expect(analysis.getByRole('img', { name: 'Oscilloscope plot' })).toHaveAttribute('data-ready', 'true');
  const position = analysis.getByRole('slider', { name: 'Analysis position' });
  const before = Number(await position.inputValue());
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(before + .3);
  assert(await element.evaluate(audio => audio.isConnected && !audio.paused));
  await button(page, 'Back').click();
  await expect(button(source, 'Pause audio')).toBeVisible();
  assert(await element.evaluate(audio => audio.isConnected && audio.closest('.react-flow__node') !== null));
  await button(source, 'Pause audio').dispatchEvent('click');
  await expect(button(source, 'Play audio')).toBeVisible();

  await openSpaceNode(page, node(waveformId));
  const expanded = page.locator('.audio-scope-expanded');
  await expect(expanded.locator('.audio-scope-legend')).toContainText('L peak 1.1000 (0.83 dBFS) at 2.250 s');
  await expect(expanded.locator('.audio-scope-legend')).toContainText('1 sample above 0 dBFS');
  await expanded.getByLabel('Display').selectOption('split');
  await expect(expanded.locator('.audio-scope-channel-legend')).toBeVisible();
  await button(expanded, 'Zoom in').click();
  await expect(button(expanded, 'Reset time view')).toBeEnabled();
  await button(page, 'Back').click();

  await openSpaceNode(page, node(spectrumId));
  await expanded.getByLabel('FFT size').hover();
  await expect(page.getByRole('tooltip')).toContainText('Hann window');
  await expanded.getByLabel('FFT size').selectOption('2048');
  await expect(expanded.locator('.audio-scope-legend')).toContainText('FFT 2048 · Hann · Hop 512 samples');
  await expect(expanded.locator('.audio-scope-legend')).toContainText('Nyquist 12 kHz');
  await expanded.getByLabel('Channel').selectOption('left');
  const time = 64 * 512 / rate;
  await expanded.getByRole('slider', { name: 'Analysis position' }).fill(String(time));
  const band = Math.floor(128 * Math.log(200 / 20) / Math.log(12000 / 20));
  const bandRatio = (band + .5) / 128;
  await readPlot(bandRatio, .5);
  const spectrumLevel = await expanded.getByLabel('Audio scope measurement').innerText();
  await button(page, 'Back').click();
  await openSpaceNode(page, node(spectrogramId));
  await expect(expanded.getByLabel('FFT size')).toHaveValue('2048');
  await expect(expanded.getByLabel('Channel')).toHaveValue('left');
  await expect(expanded.getByLabel('Intensity in dBFS')).toBeVisible();
  await readPlot(time / duration, 1 - bandRatio);
  const spectrogramLevel = await expanded.getByLabel('Audio scope measurement').innerText();
  assert.match(spectrumLevel, /-?\d+\.\d+ dBFS/);
  assert.ok(spectrogramLevel.endsWith(spectrumLevel), spectrumLevel + ' differs from ' + spectrogramLevel);
  await button(page, 'Back').click();

  async function readPlot(x, y) {
    const box = await expanded.locator('canvas').boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 74 + (box.width - 118) * x, box.y + 18 + (box.height - 57) * y);
  }

  const video = node(movieId);
  await expect(video.getByRole('slider', { name: 'Seek video' })).toBeEnabled();
  await button(video, 'Play video').dispatchEvent('click');
  await expect(button(video, 'Pause video')).toBeVisible();
  const videoElement = await video.locator('video').elementHandle();
  await openSpaceNode(page, node(histogramId));
  const videoTime = await videoElement.evaluate(media => media.currentTime);
  await expect.poll(() => videoElement.evaluate(media => media.currentTime)).toBeGreaterThan(videoTime + .3);
  const histogram = page.locator('.space-scope-expanded .space-scope-status');
  await expect(histogram).toContainText('RGB8');
  await expect(histogram).not.toHaveText(await histogram.innerText());
  await button(page, 'Back').click();
  await expect(button(video, 'Pause video')).toBeVisible();
  await button(video, 'Pause video').dispatchEvent('click');

  await openSpaceNode(page, node(silentId));
  const silentViewer = page.getByRole('dialog', { name: path.basename(silent) });
  await expect(silentViewer.getByRole('slider', { name: 'Seek video' })).toBeEnabled();
  await expect(silentViewer.getByRole('img', { name: 'Audio waveform' })).toHaveCount(0);
  await expect(silentViewer.getByRole('slider', { name: 'Volume' })).toHaveCount(0);
  const silentVideo = silentViewer.locator('video');
  await expect(silentViewer.locator('.file-viewer-layout')).toBeFocused();
  assert(await silentVideo.evaluate(video => video.paused));
  await page.keyboard.press('Space');
  await expect(button(silentViewer, 'Pause video')).toBeVisible();
  await expect.poll(() => silentVideo.evaluate(video => video.currentTime)).toBeGreaterThan(.05);
  await silentViewer.locator('.space-video-picture').click();
  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await expect(button(silentViewer, 'Play video')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(silentViewer).toHaveCount(0);
  const silentSelection = { projectId: space.projectId, nodeId: silentId,
    versionId: space.nodes.find(item => item.id === silentId).content.asset.versionId };
  const audioReplies = await page.evaluate(async input => {
    const api = window.forge.project;
    return [await api.audioScope(input), await api.oscilloscopeSegment({ ...input, second: 0 }),
      await api.oscilloscopeSegment({ ...input, second: 1 })];
  }, silentSelection);
  assert.deepEqual(audioReplies.map(reply => reply.error?.code), Array(3).fill('AUDIO_TRACK_MISSING'));
  await expect.poll(async () => {
    const logs = await page.evaluate(() => window.forge.project.logsPage({
      before: null, level: 'warning', query: 'AUDIO_TRACK_MISSING',
    }));
    return logs.value?.rows.map(row => row.details.operation).sort();
  }).toEqual(['audioOverview', 'oscilloscopeSamples']);
  const playbackLogs = await page.evaluate(() => window.forge.project.logsPage({
    before: null, query: 'Build playback waveform',
  }));
  assert.equal(playbackLogs.value?.rows.length, 0);

  await openSpaceNode(page, source);
  const viewer = page.getByRole('dialog', { name: path.basename(wav) });
  const expandedWaveform = viewer.getByRole('img', { name: 'Audio waveform' });
  await expect(expandedWaveform).toBeVisible();
  assert((await expandedWaveform.evaluate(element => element.clientHeight)) > previewHeight);
  await button(viewer, 'Play audio').hover();
  await expect(button(viewer, 'Play audio')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(viewer.locator('.file-viewer-layout')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(button(viewer, 'Pause audio')).toBeVisible();
  const fullscreen = await viewer.locator('audio').elementHandle();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  assert(await fullscreen.evaluate(audio => audio.isConnected && !audio.paused));
  await openSpaceNode(page, source);
  await expect(button(viewer, 'Pause audio')).toBeVisible();
  await button(viewer, 'Pause audio').press('Space');
  await expect(button(viewer, 'Play audio')).toBeVisible();
  console.log('Audio preview recovery, WAV import, stereo waveform, silent video, monitor refresh, and continuous playback PASS (' + samplesSeen + ' distinct traces in 700 ms).');
} finally {
  await app.close();
}
