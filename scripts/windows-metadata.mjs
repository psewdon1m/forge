import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fileDigest } from './release-format.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
export const windowsIcon = path.join(root, 'apps', 'desktop', 'anvil.ico');
export const electronRuntimeFiles = [
  'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'dxcompiler.dll', 'ffmpeg.dll', 'icudtl.dat',
  'LICENSE', 'LICENSES.chromium.html', 'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'version',
  'vk_swiftshader_icd.json', 'vk_swiftshader.dll', 'vulkan-1.dll', 'locales',
];

const identities = {
  desktop: ['Forge', 'Forge.exe'],
  core: ['Forge Core', 'forge-core.exe'],
  updater: ['Forge Update Helper', 'forge-update-helper.exe'],
  launcher: ['Forge Launcher', 'Forge Launcher.exe'],
};

async function downloadResourceEditor(version) {
  const url = 'https://github.com/electron/rcedit/releases/download/v' + version + '/rcedit-x64.exe';
  let failure;
  for (const wait of [0, 1_000, 3_000]) {
    if (wait) await delay(wait);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      failure = error;
    }
  }
  throw new Error('Could not download the Windows resource editor after three attempts', { cause: failure });
}

async function resourceEditor() {
  const version = '2.0.0';
  const sha256 = '3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a';
  const editor = path.join(root, '.local', 'bin', 'rcedit-x64-' + version + '.exe');
  try {
    if (await fileDigest(editor) !== sha256) throw new Error('Installed Windows resource editor digest mismatch');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const bytes = await downloadResourceEditor(version);
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Windows resource editor digest mismatch');
    await mkdir(path.dirname(editor), { recursive: true });
    const download = editor + '.' + randomUUID();
    try {
      await writeFile(download, bytes, { flag: 'wx' });
      await link(download, editor).catch(async error => {
        if (error.code !== 'EEXIST' || await fileDigest(editor) !== sha256) throw error;
      });
    } finally {
      await rm(download, { force: true });
    }
  }
  return editor;
}

export async function applyWindowsMetadata(version, executables) {
  const editor = await resourceEditor();
  for (const [role, executable] of Object.entries(executables)) {
    const [description, filename] = identities[role];
    execFileSync(editor, [executable, '--set-icon', windowsIcon, '--set-file-version', version,
      '--set-product-version', version, '--set-version-string', 'ProductName', 'Forge',
      '--set-version-string', 'CompanyName', 'Forge', '--set-version-string', 'FileDescription', description,
      '--set-version-string', 'InternalName', path.parse(filename).name,
      '--set-version-string', 'OriginalFilename', filename], { windowsHide: true, stdio: 'inherit' });
  }
}
