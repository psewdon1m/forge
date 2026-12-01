import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ffmpeg } from './media-decoder.mjs';

const run = promisify(execFile);
const demuxers = new Map([
  ['audio/wav', 'wav'], ['audio/mpeg', 'mp3'], ['audio/flac', 'flac'], ['audio/aac', 'aac'], ['audio/mp4', 'mov'],
  ['video/mp4', 'mov'], ['video/quicktime', 'mov'], ['video/webm', 'matroska'], ['video/x-matroska', 'matroska'],
]);
let queue = Promise.resolve();
const waveforms = new WeakMap();

export function mediaWaveform(copy) {
  if (!copy || !demuxers.has(copy.mime)) return undefined;
  let pending = waveforms.get(copy);
  if (!pending) {
    pending = queue.then(() => analyze(copy));
    waveforms.set(copy, pending);
    queue = pending.catch(() => {});
  }
  return pending;
}

async function analyze(copy) {
  const program = ffmpeg();
  if (!program) throw new Error('FFmpeg is required for the playback waveform.');
  const input = ['-protocol_whitelist', 'file', '-max_alloc', '134217728', '-f', demuxers.get(copy.mime), '-i', copy.file];
  const { SystemRoot, WINDIR } = process.env;
  const options = { cwd: copy.directory, windowsHide: true, env: { SystemRoot, WINDIR },
    timeout: 20_000, maxBuffer: 512 * 1024, encoding: 'buffer' };
  const probe = path.join(path.dirname(program), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  const info = await run(probe, [
    '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate:format=duration', '-of', 'json', ...input,
  ], { ...options, timeout: 5_000 }).then(({ stdout }) => JSON.parse(stdout));
  if (!info?.streams?.length) return null;
  const duration = Number(info?.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('The audio duration is unavailable.');
  const rate = Number(info?.streams?.[0]?.sample_rate);
  const waveformRate = Math.min(24000, Math.max(1000, Math.floor(8_000_000 / duration)));
  const frames = Math.max(1, Math.ceil(duration * waveformRate));
  const columns = Math.min(2048, frames);
  const peaks = new Int16Array(columns * 2);
  const child = spawn(program, [
    '-hide_banner', '-v', 'error', '-nostdin', '-threads', '1', ...input, '-map', '0:a:0',
    '-filter_threads', '1', '-af', 'aresample=' + waveformRate + ':async=1:first_pts=0',
    '-t', String(duration), '-ac', '2', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
  ], { cwd: copy.directory, windowsHide: true, env: { SystemRoot, WINDIR }, stdio: ['ignore', 'pipe', 'ignore'] });
  const done = new Promise(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  const timer = setTimeout(() => child.kill(), 20_000);
  let frame = 0;
  let remainder = Buffer.alloc(0);
  try {
    for await (const chunk of child.stdout) {
      const pcm = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
      const end = pcm.length - pcm.length % 4;
      for (let offset = 0; offset < end && frame < frames; offset += 4, frame++) {
        const bin = 2 * Math.floor(frame * columns / frames);
        const left = pcm.readInt16LE(offset);
        const right = pcm.readInt16LE(offset + 2);
        peaks[bin] = Math.min(peaks[bin], left, right);
        peaks[bin + 1] = Math.max(peaks[bin + 1], left, right);
      }
      remainder = pcm.subarray(end);
    }
    if (!await done || !frame) throw new Error('No audio samples could be decoded.');
    return { peaks: Buffer.from(peaks.buffer).toString('base64'), sampleRate: rate > 0 ? rate : undefined };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

export async function compatibleAudio(copy) {
  const program = ffmpeg();
  const demuxer = demuxers.get(copy.mime);
  if (!program || !demuxer) throw new Error('FFmpeg is required to play this audio codec.');
  const file = path.join(copy.directory, 'playback.flac');
  const limit = 512 * 1024 * 1024;
  const { SystemRoot, WINDIR } = process.env;
  await run(program, [
    '-hide_banner', '-v', 'error', '-nostdin', '-n', '-protocol_whitelist', 'file', '-max_alloc', '134217728',
    '-f', demuxer, '-i', copy.file, '-map', '0:a:0', '-map_metadata', '-1', '-ac', '2', '-c:a', 'flac',
    '-fs', String(limit), file,
  ], { cwd: copy.directory, windowsHide: true, env: { SystemRoot, WINDIR }, timeout: 90_000, maxBuffer: 128 * 1024 });
  const info = await stat(file);
  if (!info.size || info.size >= limit) throw new Error('Compatible audio exceeds the playback limit.');
  return { ...copy, file };
}
