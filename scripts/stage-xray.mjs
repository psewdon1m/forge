import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyXrayFile, xrayArchiveUrl, xrayDevelopmentDirectory, xrayRelease } from '../apps/desktop/xray-release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const exists = async file => stat(file).then(() => true, error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

async function verifyExtracted(directory) {
  const [engine, license] = await Promise.all([
    verifyXrayFile(path.join(directory, 'xray.exe'), xrayRelease.executableSha256),
    verifyXrayFile(path.join(directory, 'LICENSE'), xrayRelease.licenseSha256),
  ]);
  if (!engine || !license) throw new Error('The staged Xray executable or license failed SHA-256 verification.');
}

export async function stageXray(archiveSource) {
  const destination = xrayDevelopmentDirectory(root);
  if (await exists(destination)) {
    await verifyExtracted(destination);
    return destination;
  }
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const scratch = await mkdtemp(path.join(parent, '.stage-'));
  const extracted = path.join(scratch, 'runtime');
  try {
    const archive = path.join(scratch, xrayRelease.archive);
    if (archiveSource) await copyFile(archiveSource, archive);
    else {
      const reply = await fetch(xrayArchiveUrl, { signal: AbortSignal.timeout(120_000) });
      if (!reply.ok) throw new Error('Xray download failed with HTTP ' + reply.status);
      await writeFile(archive, Buffer.from(await reply.arrayBuffer()), { flag: 'wx' });
    }
    if (!await verifyXrayFile(archive, xrayRelease.archiveSha256)) throw new Error('The Xray archive failed SHA-256 verification.');
    await mkdir(extracted);
    execFileSync(process.platform === 'win32' ? 'tar.exe' : 'bsdtar', ['-xf', archive, '-C', extracted, 'xray.exe', 'LICENSE'], {
      windowsHide: true, stdio: 'inherit',
    });
    await verifyExtracted(extracted);
    await rename(extracted, destination).catch(async error => {
      if (!await exists(destination)) throw error;
      await verifyExtracted(destination);
    });
    return destination;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length > 3) throw new Error('Usage: node scripts/stage-xray.mjs [PINNED_ARCHIVE]');
  console.log(await stageXray(process.argv[2]));
}
