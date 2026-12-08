import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { ffmpeg } from './media-decoder.mjs';
import { nativeToolPath } from './native-tool-path.mjs';

export const mediaDemuxers = 'mov,matroska,wav,aiff,mp3,aac,flac,ogg,avi,asf,mpeg,mpegts,image2,image2pipe,png_pipe,jpeg_pipe,tiff_pipe,webp_pipe,gif';

function ffprobe() {
  const configured = process.env.FORGE_METADATA_FFPROBE;
  const ffmpegPath = ffmpeg();
  const candidate = configured || (ffmpegPath && path.join(path.dirname(ffmpegPath), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'));
  return candidate && path.isAbsolute(candidate) && statSync(candidate, { throwIfNoEntry: false })?.isFile() ? candidate : null;
}

export async function streamMedia(program, source, cwd, args, signal, consume) {
  signal.throwIfAborted();
  const file = await open(source, 'r');
  const { SystemRoot, WINDIR } = process.env;
  try {
    const child = spawn(nativeToolPath(program), args, {
      stdio: [file.fd, 'pipe', 'pipe'], signal, cwd, windowsHide: true,
      env: { SystemRoot, WINDIR, TEMP: cwd, TMP: cwd },
    });
    let failed = false;
    child.on('error', () => { failed = true; });
    const closed = new Promise(resolve => child.once('close', code => resolve(!failed && code === 0)));
    const watchdog = setTimeout(() => child.kill(), 60_000);
    child.stdout.on('data', () => watchdog.refresh());
    child.stdout.pause();
    try {
      const result = await consume(child.stdout, child.stderr);
      const success = await closed;
      signal.throwIfAborted();
      return { success, result };
    } finally {
      clearTimeout(watchdog);
      child.kill();
      await closed;
    }
  } finally { await file.close(); }
}

export async function probeVideo(source, directory, signal) {
  const program = ffprobe();
  if (!program) return null;
  const argumentsForProbe = ['-v', 'error', '-protocol_whitelist', 'fd', '-format_whitelist', mediaDemuxers,
    '-show_entries', 'format=start_time,duration:stream=index,codec_type,codec_name,start_time,duration:stream_disposition=attached_pic:stream_tags=language',
    '-of', 'json', 'fd:'];
  try {
    const output = await streamMedia(program, source, directory, argumentsForProbe,
      AbortSignal.any([signal, AbortSignal.timeout(30_000)]), async (stdout, stderr) => {
        stderr.resume();
        let bytes = 0;
        const chunks = [];
        for await (const chunk of stdout) {
          bytes += chunk.length;
          if (bytes > 512 * 1024) throw new Error('Video stream list limit');
          chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      });
    if (!output.success || !Array.isArray(output.result?.streams) || output.result.streams.length > 64) return null;
    const time = value => value !== null && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0
      ? Math.round(Number(value) * 1000) : null;
    const tracks = output.result.streams.filter(item => Number.isSafeInteger(item.index) && item.index >= 0 &&
      ['video', 'audio', 'subtitle'].includes(item.codec_type) && item.disposition?.attached_pic !== 1)
      .map(item => ({ index: item.index, kind: item.codec_type, codec: String(item.codec_name ?? '').slice(0, 64),
        durationMs: time(item.duration), language: /^[a-z-]{2,16}$/i.test(item.tags?.language ?? '') ? item.tags.language : null }));
    const durationMs = time(output.result.format?.duration);
    return { durationMs, tracks };
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

export function decodeTrack(source, directory, track, options, signal, consume, { showInfo = false } = {}) {
  const program = ffmpeg();
  if (!program) throw new Error('Video decoder unavailable');
  const args = ['-hide_banner', '-v', showInfo ? 'info' : 'error', '-nostats', '-nostdin', '-xerror',
    '-max_alloc', '134217728', '-filter_threads', '1', '-protocol_whitelist', 'fd', '-format_whitelist', mediaDemuxers,
    '-threads', '2', '-max_pixels', '16777216', '-copyts', '-start_at_zero', '-i', 'fd:',
    '-map', '0:' + track, '-map_metadata', '-1', '-map_chapters', '-1', ...options, 'pipe:1'];
  return streamMedia(program, source, directory, args, signal, consume);
}

// Fixed-size framing retains one incomplete frame even when the decoder splits a frame across many writes.
export async function* blocks(input, length) {
  let pending = Buffer.allocUnsafe(length);
  let filled = 0;
  for await (const chunk of input) {
    let at = 0;
    while (at < chunk.length) {
      const size = Math.min(chunk.length - at, length - filled);
      chunk.copy(pending, filled, at, at + size);
      at += size;
      filled += size;
      if (filled === length) {
        yield pending;
        pending = Buffer.allocUnsafe(length);
        filled = 0;
      }
    }
  }
  if (filled) yield pending.subarray(0, filled);
}

export function frameTimestamps(stderr) {
  const queue = [];
  let waiter;
  let closed = false;
  let text = '';
  stderr.on('data', chunk => {
    text += chunk.toString('ascii');
    const lines = text.split('\n');
    text = lines.pop().slice(-4096);
    for (const line of lines) {
      const match = /showinfo.*?\bn:\s*(\d+)\s+pts:\s*-?\d+\s+pts_time:\s*([-+0-9.eE]+)/u.exec(line);
      if (match && queue.length < 256) queue.push({ index: Number(match[1]), timeMs: Math.round(Number(match[2]) * 1000) });
    }
    if (queue.length) waiter?.();
  });
  function close() { closed = true; waiter?.(); }
  stderr.on('end', close).on('close', close).on('error', close);
  return async () => {
    if (!queue.length && !closed) await new Promise(resolve => { waiter = resolve; });
    waiter = undefined;
    return queue.shift() ?? null;
  };
}
