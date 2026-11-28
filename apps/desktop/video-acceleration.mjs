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
      '-show_entries', 'stream=codec_name,pix_fmt,color_transfer,width,height', '-of', 'json', item.file,
    ], { cwd, env: environment(cwd), windowsHide: true, timeout: 5000, maxBuffer: 32 * 1024 });
    return JSON.parse(stdout).streams?.[0];
  } catch {
    return undefined;
  }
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
