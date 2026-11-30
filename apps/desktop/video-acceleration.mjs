import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const nvencProbes = new Map();
const environment = cwd => {
  const { SystemRoot, WINDIR } = process.env;
  return { SystemRoot, WINDIR, TEMP: cwd, TMP: cwd };
};

export function videoDemuxer(format) {
  return format === 'mkv' || format === 'webm' ? 'matroska' : 'mov';
}

export async function inspectVideo(executable, item, cwd) {
  if (!executable || process.platform !== 'win32') return;
  const probe = path.join(path.dirname(executable), 'ffprobe.exe');
  try {
    const { stdout } = await run(probe, [
      '-v', 'error', '-protocol_whitelist', 'file', '-max_alloc', '268435456',
      '-f', videoDemuxer(item.format), '-select_streams', 'V:0',
      '-show_entries', 'stream=codec_name,pix_fmt,color_transfer,width,height,avg_frame_rate,r_frame_rate,nb_frames', '-of', 'json', item.file,
    ], { cwd, env: environment(cwd), windowsHide: true, timeout: 5000, maxBuffer: 32 * 1024 });
    return JSON.parse(stdout).streams?.[0];
  } catch {
    return undefined;
  }
}

function parseRate(value) {
  if (typeof value !== 'string' || !/^\d+\/\d+$/.test(value)) return;
  const [numerator, denominator] = value.split('/').map(Number);
  const rate = numerator / denominator;
  return Number.isFinite(rate) && rate > 0 ? rate : undefined;
}

export async function videoFrameInfo(executable, item, cwd) {
  const stream = await inspectVideo(executable, item, cwd);
  if (!stream) return;
  const averageRate = parseRate(stream.avg_frame_rate);
  const nominalRate = parseRate(stream.r_frame_rate);
  const rate = averageRate ?? nominalRate;
  if (!rate) return;
  const count = Number(stream.nb_frames);
  return { rate, count: Number.isSafeInteger(count) && count > 0 ? count : undefined,
    estimated: !averageRate || !nominalRate || averageRate !== nominalRate };
}

export async function nvencExecutable(executable, cwd) {
  if (!executable || process.platform !== 'win32') return;
  const configured = process.env.FORGE_MEDIA_NVENC_FFMPEG;
  const encoder = configured && path.isAbsolute(configured) && statSync(configured, { throwIfNoEntry: false })?.isFile()
    ? configured : executable;
  let pending = nvencProbes.get(encoder);
  if (!pending) {
    pending = run(encoder, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=size=320x240:rate=24',
      '-frames:v', '1', '-c:v', 'h264_nvenc', '-f', 'null', 'NUL',
    ], { cwd, env: environment(cwd), windowsHide: true, timeout: 5000, maxBuffer: 32 * 1024 })
      .then(() => encoder, () => undefined);
    nvencProbes.set(encoder, pending);
  }
  return pending;
}
