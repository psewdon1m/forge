import { execFile } from 'node:child_process';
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
    pending = queue.then(() => analyze(copy)).catch(() => null);
    waveforms.set(copy, pending);
    queue = pending;
  }
  return pending;
}

async function analyze(copy) {
  const program = ffmpeg();
  if (!program) return null;
  const input = ['-protocol_whitelist', 'file', '-max_alloc', '134217728', '-f', demuxers.get(copy.mime), '-i', copy.file];
  const { SystemRoot, WINDIR } = process.env;
  const options = { cwd: copy.directory, windowsHide: true, env: { SystemRoot, WINDIR },
    timeout: 20_000, maxBuffer: 512 * 1024, encoding: 'buffer' };
  const probe = path.join(path.dirname(program), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  const info = await run(probe, [
    '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate:format=duration', '-of', 'json', ...input,
  ], { ...options, timeout: 5_000 }).then(({ stdout }) => JSON.parse(stdout), () => undefined);
  if (info && !info.streams?.length) return null;
  const duration = Number(info?.format?.duration);
  const knownDuration = Number.isFinite(duration) && duration > 0;
  const rate = Number(info?.streams?.[0]?.sample_rate);
  const waveformRate = knownDuration ? Math.max(100, Math.min(1000, Math.floor(4_000_000 / duration))) : 1000;
  const align = knownDuration ? ',apad,atrim=duration=' + duration.toFixed(6) : '';
  const { stdout } = await run(program, [
    '-hide_banner', '-v', 'error', '-nostdin', '-filter_complex_threads', '1', ...input,
    '-filter_complex', '[0:a:0]aformat=channel_layouts=mono,aresample=' + waveformRate + ':async=1:first_pts=0' +
      align + ',showwavespic=s=960x44:colors=0x555555[v]',
    '-map', '[v]', '-frames:v', '1', '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
  ], options);
  if (!stdout.length) return null;
  return { src: 'data:image/png;base64,' + stdout.toString('base64'), sampleRate: rate > 0 ? rate : undefined };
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
