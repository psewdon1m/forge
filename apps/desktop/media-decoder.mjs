import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { chmod, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { historyText } from './project-history.mjs';
import { nativeToolPath } from './native-tool-path.mjs';

const maxOutput = 256 * 1024 * 1024;
let pending = Promise.resolve();
let activeDecoder;

export function mediaDecoderPid(projectId) {
  return activeDecoder?.projectId === projectId ? activeDecoder.pid : undefined;
}

export function ffmpeg() {
  const file = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const configured = process.env.FORGE_MEDIA_FFMPEG;
  const bundled = process.resourcesPath && path.join(process.resourcesPath, 'bin', 'metadata-tools', file);
  const candidates = configured ? [configured] : [bundled, ...(process.env.PATH ?? '').split(path.delimiter)
    .filter(directory => path.isAbsolute(directory)).map(directory => path.join(directory, file))].filter(Boolean);
  const executable = candidates.find(candidate => path.isAbsolute(candidate) && statSync(candidate, { throwIfNoEntry: false })?.isFile());
  return executable && nativeToolPath(executable);
}

export async function runWorkflowMedia(args, cwd, onProgress, executable = ffmpeg(), signal, outputDuration) {
  if (!executable) throw new Error('FFmpeg is required for this media format.');
  const { SystemRoot, WINDIR } = process.env;
  const progressArgs = onProgress ? ['-nostats', '-stats_period', '0.5', '-progress', 'pipe:1'] : [];
  const child = spawn(nativeToolPath(executable), ['-hide_banner', '-loglevel', onProgress ? 'level+info' : 'error',
    '-nostdin', '-n', '-threads', '2', '-max_alloc', '268435456', ...progressArgs, ...args], {
    cwd, env: { SystemRoot, WINDIR, TEMP: cwd, TMP: cwd },
    windowsHide: true, signal, stdio: ['ignore', onProgress ? 'pipe' : 'ignore', 'pipe'],
  });
  let message = '';
  if (onProgress) {
    // Read the duration reported for this input by the same FFmpeg process.
    let durationUs = outputDuration > 0 ? outputDuration * 1e6 : undefined;
    createInterface({ input: child.stderr }).on('line', line => {
      if (!durationUs) {
        const duration = /^\[info\]\s+Duration: (\d+):(\d+):(\d+(?:\.\d+)?),/.exec(line);
        if (duration) durationUs = (Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])) * 1e6;
      }
      if (message.length < 4096 && /\[(error|fatal|panic)\]/.test(line)) message += line.slice(0, 4096 - message.length) + '\n';
    });
    createInterface({ input: child.stdout }).on('line', line => {
      const timestamp = /^out_time_us=(\d+)$/.exec(line);
      if (durationUs && timestamp) onProgress(Math.min(.99, Number(timestamp[1]) / durationUs));
    });
  } else {
    child.stderr.on('data', chunk => { if (message.length < 4096) message += chunk.toString(); });
  }
  const timer = setTimeout(() => child.kill(), 15 * 60_000);
  try {
    await new Promise((resolve, reject) => {
      let processError;
      child.once('error', error => { processError = error; });
      child.once('close', code => code === 0 && !processError ? resolve() :
        reject(processError ?? new Error(historyText(message || 'FFmpeg failed.'))));
    });
  } finally { clearTimeout(timer); }
}

export function compatibleVideo(copy, format, kind, isCurrent, projectId, fullResolution = false) {
  // Poster requests and players share one converter so a gallery cannot start multiple software decoders at once.
  const result = pending.then(() => isCurrent() && convert(copy, format, kind, projectId, fullResolution));
  pending = result.catch(() => {});
  return result;
}

async function convert(copy, format, kind, projectId, fullResolution) {
  const executable = ffmpeg();
  if (!executable) throw new Error('FFmpeg is required to play this video codec.');
  const poster = kind === 'poster' || kind === 'scope';
  const forScope = kind === 'scope' || kind === 'scopePlayback';
  const inputFormat = format === 'mkv' || format === 'webm' ? 'matroska' : 'mov';
  const [width, height] = poster ? [360, 360] : [1920, 1080];
  const sizing = forScope || fullResolution && !poster ? [] : ['-vf', "scale=w='min(iw," + width + ")':h='min(ih," + height +
    ")':force_original_aspect_ratio=decrease:force_divisible_by=2"];
  const argumentsForVideo = [
    '-hide_banner', '-v', 'error', '-nostdin', '-max_alloc', '134217728', '-filter_threads', '1',
    '-protocol_whitelist', 'fd', '-f', inputFormat, '-threads', '2', '-max_pixels', '16777216', '-i', 'fd:',
    '-map', '0:V:0', '-map_metadata', '-1', '-map_chapters', '-1', ...sizing,
    ...(forScope
      ? ['-pix_fmt', 'yuv444p', '-c:v', 'libvpx-vp9', '-lossless', '1']
      : fullResolution && !poster ? ['-pix_fmt', 'yuv420p', '-c:v', 'libvpx-vp9', '-crf', '17', '-b:v', '0']
        : ['-pix_fmt', 'yuv420p', '-c:v', 'libvpx', '-b:v', '2M']),
    '-deadline', 'realtime', '-cpu-used', '6', '-threads', '2',
    ...(poster ? ['-frames:v', '1', '-an'] : ['-map', '0:a:0?', '-c:a', 'libopus']),
    '-fs', String(maxOutput), '-f', 'webm', 'fd:',
  ];
  const output = path.join(copy.directory, 'playback.webm');
  const source = await open(copy.file, 'r');
  try {
    const destination = await open(output, 'wx');
    try {
      const { SystemRoot, WINDIR } = process.env;
      const child = spawn(executable, argumentsForVideo, {
        cwd: copy.directory, env: { SystemRoot, WINDIR, TEMP: copy.directory, TMP: copy.directory },
        stdio: [source.fd, destination.fd, 'ignore'], windowsHide: true,
      });
      activeDecoder = { projectId, pid: child.pid };
      const timeout = setTimeout(() => child.kill(), poster ? 12_000 : 120_000);
      try {
        await new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('close', code => code === 0 ? resolve() : reject(new Error('The video could not be decoded within the playback limits.')));
        });
        const { size } = await destination.stat();
        if (size === 0 || size >= maxOutput) throw new Error('The compatible video exceeds the playback limits.');
      } finally {
        activeDecoder = undefined;
        clearTimeout(timeout);
      }
    } finally {
      await destination.close();
    }
  } finally {
    await source.close();
  }
  await chmod(copy.file, 0o600).then(() => unlink(copy.file)).catch(() => {});
  return { directory: copy.directory, file: output };
}
