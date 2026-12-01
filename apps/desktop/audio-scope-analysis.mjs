import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createAudioAnalysis, fftSizes } from './audio-scope-math.mjs';
import { ffmpeg } from './media-decoder.mjs';

const probe = promisify(execFile);
const demuxers = {
  wav: 'wav', mp3: 'mp3', flac: 'flac', aac: 'aac', m4a: 'mov',
  mp4: 'mov', mov: 'mov', webm: 'matroska', mkv: 'matroska',
};

export const supportsAudioScope = format => Object.hasOwn(demuxers, format);

function analyzeAudioScope(copy, format, track, fftSize) {
  if (!fftSizes.includes(fftSize)) throw new Error('Unsupported FFT size.');
  const video = ['mp4', 'mov', 'mkv', 'webm'].includes(format);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { copy, demuxer: demuxers[format], track, fftSize, video } });
    worker.once('message', reply => reply.error ? reject(new Error(reply.error)) : resolve(reply.value));
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('The audio analyzer stopped unexpectedly.')));
  });
}

function audioDecoder(copy, demuxer) {
  const executable = ffmpeg();
  if (!executable) throw new Error('FFmpeg is required for audio analysis.');
  const ffprobe = path.join(path.dirname(executable), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  const { SystemRoot, WINDIR } = process.env;
  const options = { cwd: copy.directory, windowsHide: true, env: { SystemRoot, WINDIR } };
  const input = ['-protocol_whitelist', 'file', '-max_alloc', '134217728', '-f', demuxer, '-i', copy.file];
  return { executable, ffprobe, options, input };
}

async function audioTrack({ ffprobe, options, input }) {
  const { stdout } = await probe(ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
    'stream=sample_rate,channels,duration:format=duration', '-of', 'json', ...input],
    { ...options, timeout: 8000, maxBuffer: 64 * 1024 }).catch(() => {
    throw new Error('FFprobe could not read the audio track.');
  });
  const { streams, format } = JSON.parse(stdout);
  const stream = streams?.[0];
  if (!stream) throw Object.assign(new Error('This file has no audio track.'), { code: 'AUDIO_TRACK_MISSING' });
  const duration = Number(format?.duration ?? stream.duration);
  const sampleRate = Number(stream.sample_rate);
  const sourceChannels = Number(stream.channels);
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isInteger(sampleRate) || sampleRate < 1000 || sampleRate > 384000 ||
      !Number.isInteger(sourceChannels) || sourceChannels < 1) {
    throw new Error('The audio duration, sample rate or channel count is unavailable.');
  }
  return { duration, sampleRate, sourceChannels, channels: Math.min(sourceChannels, 2) };
}

function decodedAudio({ input }, track, { seek = 0, trim, limit, pad = false } = {}) {
  const filters = ['aresample=' + track.sampleRate + ':async=1:first_pts=0'];
  if (track.sourceChannels > 2) filters.push('pan=stereo|c0=c0|c1=c1');
  if (pad) filters.push('apad');
  if (trim) filters.push('atrim=start_sample=' + trim[0] + ':end_sample=' + trim[1]);
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1',
    ...(seek > 0 ? ['-ss', String(seek)] : []), ...input, '-map', '0:a:0',
    '-filter_threads', '1', '-af', filters.join(','), ...(limit ? ['-t', String(limit)] : []),
    '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'];
}

export async function openAudioScopeSource(copy, format) {
  if (!supportsAudioScope(format)) throw new Error('Connect one audio or video file.');
  const decoder = audioDecoder(copy, demuxers[format]);
  const track = await audioTrack(decoder);
  const video = ['mp4', 'mov', 'mkv', 'webm'].includes(format);
  async function samplesAt(second) {
    // Overlap leaves enough samples for a 100 ms view and a trigger search at either side of a boundary.
    const { duration, sampleRate, channels } = track;
    const firstSample = Math.max(0, Math.round((Math.min(second, duration) - .12) * sampleRate));
    const count = Math.max(1, Math.min(Math.ceil(1.42 * sampleRate), Math.ceil(duration * sampleRate) - firstSample));
    // Lossy decoders may need packets from before the first requested sample.
    const seekSample = Math.max(0, firstSample - Math.ceil(.5 * sampleRate));
    const offset = firstSample - seekSample;
    const { stdout } = await probe(decoder.executable, decodedAudio(decoder, track, {
      seek: seekSample / sampleRate, trim: [offset, offset + count], pad: video,
    }), { ...decoder.options, encoding: 'buffer', timeout: 8000, maxBuffer: count * channels * 4 + 65536 }).catch(() => {
      throw new Error('Could not read samples at this position.');
    });
    return { ...track, firstSample, samples: stdout.toString('base64') };
  }
  return { samplesAt, measure: fftSize => analyzeAudioScope(copy, format, track, fftSize) };
}

async function analyze(copy, demuxer, track, fftSize, video) {
  const decoder = audioDecoder(copy, demuxer);
  const { executable, options } = decoder;
  if (track.duration > 7200) throw new Error('Audio scopes support files up to two hours.');
  const analysis = createAudioAnalysis(track, fftSize);
  const bytesPerFrame = track.channels * 4;
  const child = spawn(executable, decodedAudio(decoder, track, { limit: track.duration + 1 }),
    { ...options, stdio: ['ignore', 'pipe', 'ignore'] });
  const done = new Promise(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  const timer = setTimeout(() => child.kill(), 90_000);
  let remainder = Buffer.alloc(0);
  try {
    for await (const chunk of child.stdout) {
      const data = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
      const end = data.length - data.length % bytesPerFrame;
      analysis.push(data.subarray(0, end));
      remainder = data.subarray(end);
    }
    if (!await done) throw new Error('The audio track could not be decoded in time.');
    const { spectrum, envelope, ...metadata } = analysis.finish(video ? Math.round(track.duration * track.sampleRate) : undefined);
    const encode = values => Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString('base64');
    return { ...metadata, spectrum: encode(spectrum), envelope: encode(envelope) };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

if (!isMainThread && workerData?.demuxer) {
  try {
    const { copy, demuxer, track, fftSize, video } = workerData;
    parentPort.postMessage({ value: await analyze(copy, demuxer, track, fftSize, video) });
  } catch (error) {
    parentPort.postMessage({ error: error.message });
  }
}
