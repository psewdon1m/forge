
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { ffmpeg } from './media-decoder.mjs';

const probe = promisify(execFile);
const demuxers = {
  wav: 'wav', mp3: 'mp3', flac: 'flac', aac: 'aac', m4a: 'mov',
  mp4: 'mov', mov: 'mov', webm: 'matroska', mkv: 'matroska',
};
const fftSize = 4096;
const bands = 128;
const floor = -100;
const hann = Float64Array.from({ length: fftSize }, (_, index) =>
  .5 - .5 * Math.cos(2 * Math.PI * index / fftSize));
let queue = Promise.resolve();

export function analyzeAudioScope(format, withCopy) {
  if (!Object.hasOwn(demuxers, format)) throw new Error('Connect one audio or video file.');
  const pending = queue.then(() => withCopy(copy => analyze(copy, demuxers[format])));
  queue = pending.catch(() => {});
  return pending;
}

async function analyze(copy, demuxer) {
  const executable = ffmpeg();
  if (!executable) throw new Error('FFmpeg is required for audio analysis.');
  const ffprobe = path.join(path.dirname(executable), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  const { SystemRoot, WINDIR } = process.env;
  const options = { cwd: copy.directory, windowsHide: true, env: { SystemRoot, WINDIR } };
  const input = ['-protocol_whitelist', 'file', '-max_alloc', '134217728', '-f', demuxer, '-i', copy.file];
  const { stdout } = await probe(ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
    'stream=sample_rate,channels,duration:format=duration', '-of', 'json', ...input],
    { ...options, timeout: 8000, maxBuffer: 64 * 1024 }).catch(() => {
    throw new Error('FFprobe could not read the audio track.');
  });
  const { streams, format } = JSON.parse(stdout);
  const stream = streams?.[0];
  if (!stream) throw new Error('This file has no audio track.');
  const duration = Number(format?.duration ?? stream.duration);
  const sampleRate = Math.min(48000, Number(stream.sample_rate));
  if (!Number.isFinite(duration) || duration <= 0 || sampleRate < 1000 || !Number.isFinite(sampleRate)) {
    throw new Error('The audio duration or sample rate is unavailable.');
  }
  if (duration > 7200) throw new Error('Audio scopes support files up to two hours.');
  const channels = stream.channels === 1 ? 1 : 2;
  const frameCount = Math.ceil(sampleRate * duration);
  const framesPerColumn = Math.max(fftSize, Math.ceil(frameCount / 1024));
  const columns = Math.ceil(frameCount / framesPerColumn);
  const spectrum = new Uint8Array(columns * bands);
  const envelope = new Int16Array(columns * 2);
  const window = Array.from({ length: channels }, () => new Float64Array(fftSize));
  const readSpectrum = spectrumReader(sampleRate, window);
  const bytesPerFrame = channels * 2;
  const child = spawn(executable, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1', ...input,
    '-map', '0:a:0', '-filter_threads', '1', '-af', 'aresample=' + sampleRate + ':async=1:first_pts=0',
    '-ar', String(sampleRate), '-ac', String(channels), '-t', String(duration), '-c:a', 'pcm_s16le',
    '-f', 's16le', 'pipe:1'], { ...options, stdio: ['ignore', 'pipe', 'ignore'] });
  const done = new Promise(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  const timer = setTimeout(() => child.kill(), 90_000);
  let framesRead = 0;
  let column = 0;
  let length = 0;
  let captured = 0;
  let min = 32767;
  let max = -32768;
  let windowStart = Math.max(0, Math.floor((Math.min(frameCount, framesPerColumn) - fftSize) / 2));
  let remainder = Buffer.alloc(0);

  function flush() {
    // Include silence when the audio track ends before the container timeline.
    const trailingSilence = length < framesPerColumn && framesRead < frameCount;
    envelope[column * 2] = trailingSilence ? Math.min(0, min) : min;
    envelope[column * 2 + 1] = trailingSilence ? Math.max(0, max) : max;
    if (captured) readSpectrum(spectrum.subarray(column * bands, (column + 1) * bands), captured);
    column++;
    length = captured = 0;
    min = 32767;
    max = -32768;
    windowStart = Math.max(0, Math.floor((Math.min(frameCount - framesRead, framesPerColumn) - fftSize) / 2));
  }

  try {
    for await (const chunk of child.stdout) {
      const data = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
      const end = data.length - data.length % bytesPerFrame;
      for (let offset = 0; offset < end && framesRead < frameCount; offset += bytesPerFrame) {
        const capture = length >= windowStart && captured < fftSize;
        for (let channel = 0; channel < channels; channel++) {
          const sample = data.readInt16LE(offset + channel * 2);
          if (sample < min) min = sample;
          if (sample > max) max = sample;
          if (capture) window[channel][captured] = sample / 32768;
        }
        if (capture) captured++;
        framesRead++;
        if (++length === framesPerColumn) flush();
      }
      remainder = data.subarray(end);
    }
    if (!await done || !framesRead) throw new Error('The audio track could not be decoded in time.');
    if (length) flush();
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  return {
    duration, sampleRate, channels, columns, bands, step: framesPerColumn / sampleRate,
    spectrum: Buffer.from(spectrum).toString('base64'),
    envelope: Buffer.from(envelope.buffer).toString('base64'),
  };
}

function spectrumReader(sampleRate, window) {
  const real = new Float64Array(fftSize);
  const imag = new Float64Array(fftSize);
  const power = new Float64Array(fftSize / 2 + 1);
  const frequencies = Array.from({ length: bands + 1 }, (_, band) => 20 * (sampleRate / 40) ** (band / bands));
  return (output, length) => {
    power.fill(0);
    const weight = length === fftSize ? hann : Float64Array.from({ length }, (_, i) =>
      length > 2 ? .5 - .5 * Math.cos(2 * Math.PI * i / length) : 1);
    const scale = 2 / (length > 2 ? length * .5 : length);
    for (const channel of window) {
      real.fill(0);
      imag.fill(0);
      for (let i = 0; i < length; i++) real[i] = channel[i] * weight[i];
      transform(real, imag);
      for (let i = 0; i < power.length; i++) power[i] += (real[i] ** 2 + imag[i] ** 2) * scale ** 2 / window.length;
    }
    for (let i = 0; i < bands; i++) {
      const low = Math.max(1, Math.ceil(frequencies[i] * fftSize / sampleRate));
      const high = Math.min(power.length, Math.max(low + 1, Math.ceil(frequencies[i + 1] * fftSize / sampleRate)));
      let peak = 0;
      for (let bin = low; bin < high; bin++) peak = Math.max(peak, power[bin]);
      const db = 10 * Math.log10(peak);
      output[i] = Math.round(Math.max(0, Math.min(255, (db - floor) * 255 / -floor)));
    }
  };
}

function transform(real, imag) {
  for (let i = 1, j = 0; i < fftSize; i++) {
    let bit = fftSize >> 1;
    while (j & bit) { j ^= bit; bit >>= 1; }
    j ^= bit;
    if (i < j) [real[i], real[j]] = [real[j], real[i]];
  }
  for (let width = 2; width <= fftSize; width *= 2) {
    const angle = -2 * Math.PI / width;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    for (let start = 0; start < fftSize; start += width) {
      let re = 1;
      let im = 0;
      for (let index = start; index < start + width / 2; index++) {
        const peer = index + width / 2;
        const x = real[peer] * re - imag[peer] * im;
        const y = real[peer] * im + imag[peer] * re;
        real[peer] = real[index] - x;
        imag[peer] = imag[index] - y;
        real[index] += x;
        imag[index] += y;
        const next = re * cosine - im * sine;
        im = re * sine + im * cosine;
        re = next;
      }
    }
  }
}
