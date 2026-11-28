import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = path.join(root, '.local', 'metadata-tools');
const tools = [
  {
    variable: 'FORGE_METADATA_EXIFTOOL',
    folder: 'exiftool-13.64_64',
    executable: 'exiftool.exe',
    url: 'https://downloads.sourceforge.net/project/exiftool/exiftool-13.64_64.zip',
    sha256: '72c29c44d1e860eebcaefa71692d979af9858fe9a6d7d791a5e7f1dac77804af',
    entry: null,
  },
  {
    variable: 'FORGE_METADATA_FFPROBE',
    folder: 'ffmpeg-9.1-essentials_build',
    executable: 'bin/ffprobe.exe',
    url: 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.7z',
    sha256: '835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c',
    entry: 'ffmpeg-9.1-essentials_build/bin/ffprobe.exe',
    playback: 'bin/ffmpeg.exe',
  },
];

const installed = tool => path.join(directory, tool.folder, tool.executable);
const isFile = file => stat(file).then(info => info.isFile(), error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

export async function developmentMetadataEnvironment() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return {};
  const entries = await Promise.all(tools.map(async tool => {
    const executable = installed(tool);
    return !process.env[tool.variable] && await isFile(executable) ? [tool.variable, executable] : null;
  }));
  const environment = Object.fromEntries(entries.filter(Boolean));
  const bundle = tools.find(tool => tool.playback);
  const playback = path.join(directory, bundle.folder, bundle.playback);
  if (!process.env.FORGE_MEDIA_FFMPEG && await isFile(playback)) environment.FORGE_MEDIA_FFMPEG = playback;
  return environment;
}

async function stage(tool) {
  const files = tool.playback ? [tool.executable, tool.playback] : [tool.executable];
  const destination = path.join(directory, tool.folder);
  const missing = [];
  for (const file of files) if (!await isFile(path.join(destination, file))) missing.push(file);
  if (!missing.length) return installed(tool);
  const scratch = await mkdtemp(path.join(directory, '.verified-'));
  try {
    const name = path.basename(new URL(tool.url).pathname);
    const stagedArchive = path.join(scratch, name);
    const cached = path.join(directory, name);
    const bytes = await readFile(cached).catch(async error => {
      if (error.code !== 'ENOENT') throw error;
      const response = await fetch(tool.url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(name + ' download returned HTTP ' + response.status);
      return Buffer.from(await response.arrayBuffer());
    });
    if (createHash('sha256').update(bytes).digest('hex') !== tool.sha256) throw new Error(name + ' SHA-256 mismatch');
    await writeFile(stagedArchive, bytes, { flag: 'wx' });
    execFileSync('tar.exe', ['-xf', stagedArchive, '-C', scratch, ...(tool.entry ? missing.map(file => tool.folder + '/' + file) : [])], {
      windowsHide: true, stdio: 'inherit',
    });
    const extracted = path.join(scratch, tool.folder);
    if (tool.variable === 'FORGE_METADATA_EXIFTOOL') {
      await rename(path.join(extracted, 'exiftool(-k).exe'), path.join(extracted, tool.executable));
    }
    for (const file of missing) if (!await isFile(path.join(extracted, file))) throw new Error('Missing verified executable ' + file);
    if (tool.playback) {
      await mkdir(path.join(destination, 'bin'), { recursive: true });
      for (const file of missing) await rename(path.join(extracted, file), path.join(destination, file));
    } else {
      await rename(extracted, destination);
    }
    return installed(tool);
  } finally {
    if (path.dirname(scratch) === directory) await rm(scratch, { recursive: true, force: true });
  }
}

export async function stageDevelopmentPlayback() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || process.env.FORGE_MEDIA_FFMPEG) return;
  await mkdir(directory, { recursive: true });
  await stage(tools.find(tool => tool.playback));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This command stages Windows x64 development tools.');
  await mkdir(directory, { recursive: true });
  for (const file of await Promise.all(tools.map(stage))) console.log(file);
}
