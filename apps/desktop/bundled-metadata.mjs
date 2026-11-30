import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

export const exifToolRelease = Object.freeze({
  version: '13.64',
  folder: 'exiftool-13.64_64',
  sha256: '72c29c44d1e860eebcaefa71692d979af9858fe9a6d7d791a5e7f1dac77804af',
  file: 'exiftool-runtime.zip',
});

const run = promisify(execFile);

export async function bundledExifTool(resources, profile) {
  const { SystemRoot } = process.env;
  if (!SystemRoot || !path.isAbsolute(SystemRoot)) return;
  const archive = path.join(resources, 'bin', 'metadata-tools', exifToolRelease.file);
  const bytes = await readFile(archive);
  if (createHash('sha256').update(bytes).digest('hex') !== exifToolRelease.sha256) {
    throw new Error('The built-in ExifTool archive failed verification.');
  }
  // Keep the vendor ZIP intact so older Forge installers can unpack the outer release.
  const parent = path.join(profile, 'Runtime');
  const destination = path.join(parent, exifToolRelease.folder + '-' + exifToolRelease.sha256.slice(0, 12));
  const executable = path.join(destination, 'exiftool.exe');
  const ready = () => stat(executable).then(info => info.isFile(), error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  if (await ready()) return executable;
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(path.join(parent, 'exiftool-stage-'));
  try {
    await run(path.join(SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', staging],
      { windowsHide: true, timeout: 15_000 });
    const extracted = path.join(staging, exifToolRelease.folder);
    await rename(path.join(extracted, 'exiftool(-k).exe'), path.join(extracted, 'exiftool.exe'));
    try {
      await rename(extracted, destination);
    } catch (error) {
      if (!await ready()) throw error;
    }
    return executable;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
