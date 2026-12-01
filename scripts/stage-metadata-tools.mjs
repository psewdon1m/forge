import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fileDigest } from './release-format.mjs';
import { exifToolRelease } from '../apps/desktop/bundled-metadata.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = path.join(root, '.local', 'metadata-tools');
const tools = [
  {
    variable: 'FORGE_METADATA_EXIFTOOL',
    name: 'ExifTool',
    version: exifToolRelease.version,
    license: 'Artistic-1.0-Perl OR GPL-1.0-or-later',
    source: 'https://github.com/exiftool/exiftool/tree/13.64',
    folder: exifToolRelease.folder,
    executable: 'exiftool.exe',
    url: 'https://downloads.sourceforge.net/project/exiftool/exiftool-13.64_64.zip',
    sha256: exifToolRelease.sha256,
  },
  {
    variable: 'FORGE_METADATA_FFPROBE',
    name: 'FFmpeg',
    version: '9.1',
    license: 'GPL-3.0-only',
    source: 'https://github.com/FFmpeg/FFmpeg/commit/74e4393595',
    folder: 'ffmpeg-9.1-essentials_build',
    executable: 'bin/ffprobe.exe',
    url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.7z',
    mirror: 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.7z',
    sha256: '835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c',
    playback: 'bin/ffmpeg.exe',
  },
];

const installed = tool => path.join(directory, tool.folder, tool.executable);
const archiveName = tool => path.basename(new URL(tool.url).pathname);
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

async function downloadArchive(tool, name) {
  const failures = [];
  for (const url of [tool.url, tool.mirror].filter(Boolean)) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== tool.sha256) throw new Error('SHA-256 mismatch');
      return bytes;
    } catch (error) {
      failures.push(new URL(url).hostname + ': ' + error.message);
    }
  }
  throw new Error(name + ' download failed (' + failures.join('; ') + ')');
}

async function extractVerified(tool, scratch, entries) {
  const name = archiveName(tool);
  const archive = path.join(scratch, name);
  const bytes = await readFile(path.join(directory, name)).catch(async error => {
    if (error.code !== 'ENOENT') throw error;
    return downloadArchive(tool, name);
  });
  if (createHash('sha256').update(bytes).digest('hex') !== tool.sha256) throw new Error(name + ' SHA-256 mismatch');
  await writeFile(archive, bytes, { flag: 'wx' });
  execFileSync('tar.exe', ['-xf', archive, '-C', scratch, ...entries.map(file => tool.folder + '/' + file)], {
    windowsHide: true, stdio: 'inherit',
  });
  const extracted = path.join(scratch, tool.folder);
  if (!tool.playback) await rename(path.join(extracted, 'exiftool(-k).exe'), path.join(extracted, tool.executable));
  return extracted;
}

export async function stageReleaseMetadata(staging) {
  const runtime = path.join(staging, 'resources', 'bin', 'metadata-tools');
  await mkdir(runtime);
  await mkdir(directory, { recursive: true });
  const staged = [];
  for (const tool of tools) {
    const scratch = await mkdtemp(path.join(directory, '.verified-'));
    const notices = 'notices/' + tool.name.toLowerCase();
    const noticeDirectory = path.join(staging, notices);
    const executables = tool.playback ? [tool.playback, tool.executable] : [tool.executable];
    try {
      const extracted = await extractVerified(tool, scratch, tool.playback ? [...executables, 'LICENSE', 'README.txt'] : []);
      await mkdir(noticeDirectory, { recursive: true });
      await cp(path.join(extracted, 'README.txt'), path.join(noticeDirectory, 'README.txt'));
      if (tool.playback) {
        await cp(path.join(extracted, 'LICENSE'), path.join(noticeDirectory, 'LICENSE'));
      } else {
        const support = 'exiftool_files';
        await cp(path.join(scratch, archiveName(tool)), path.join(runtime, exifToolRelease.file));
        for (const file of ['LICENSE', 'Licenses_Strawberry_Perl.zip', 'readme_windows.txt']) {
          await cp(path.join(extracted, support, file), path.join(noticeDirectory, file));
        }
      }
      await writeFile(path.join(noticeDirectory, 'SOURCE.txt'),
        [tool.name + ' ' + tool.version, 'Source code: ' + tool.source, 'Binary package: ' + tool.url, ''].join('\n'),
        { flag: 'wx' });
      const binaries = await Promise.all(executables.map(async relative => {
        const name = path.basename(relative);
        const source = path.join(extracted, relative);
        if (tool.playback) await cp(source, path.join(runtime, name));
        return { name, sha256: await fileDigest(source) };
      }));
      staged.push({ name: tool.name, version: tool.version, license: tool.license, source: tool.source,
        url: tool.url, archiveSha256: tool.sha256, notices, binaries });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  return staged;
}

async function stage(tool) {
  const files = tool.playback ? [tool.executable, tool.playback] : [tool.executable];
  const destination = path.join(directory, tool.folder);
  const missing = [];
  for (const file of files) if (!await isFile(path.join(destination, file))) missing.push(file);
  if (!missing.length) return installed(tool);
  const scratch = await mkdtemp(path.join(directory, '.verified-'));
  try {
    const extracted = await extractVerified(tool, scratch, tool.playback ? missing : []);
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
