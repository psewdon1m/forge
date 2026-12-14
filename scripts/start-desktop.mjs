import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronExecutable from 'electron';
import { stageDesktopRenderer } from './desktop-renderer.mjs';
import { stageXray } from './stage-xray.mjs';
import { stageBuiltInComponents } from '../apps/desktop/pipeline-components.mjs';
import { developmentMetadataEnvironment, stageDevelopmentPlayback } from './stage-metadata-tools.mjs';
import { stageIntelligenceRuntime } from './stage-intelligence-tools.mjs';
import { fileDigest } from './release-format.mjs';
import { applyWindowsMetadata, electronRuntimeFiles, windowsIcon } from './windows-metadata.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = path.join(root, '.local');
const cache = path.join(local, 'desktop-runtime');
const runtime = path.dirname(electronExecutable);
const coreSource = path.join(local, 'bin', 'forge-core.exe');
const { version, devDependencies } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

async function cachedDirectory(name, build) {
  const destination = path.join(cache, name);
  const exists = () => stat(destination).then(info => info.isDirectory(), error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  if (await exists()) return destination;
  const staging = await mkdtemp(path.join(cache, '.stage-'));
  try {
    await build(staging);
    await rename(staging, destination).catch(async error => {
      if (!await exists()) throw error;
    });
  } finally {
    if (path.dirname(staging) === cache) await rm(staging, { recursive: true, force: true });
  }
  return destination;
}

async function prepareWindowsDesktop() {
  const [iconDigest, metadataDigest, electronDigest, coreDigest] = await Promise.all([
    fileDigest(windowsIcon), fileDigest(new URL('./windows-metadata.mjs', import.meta.url)), fileDigest(electronExecutable),
    fileDigest(coreSource).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    }),
  ]);
  const key = source => createHash('sha256').update([version, iconDigest, metadataDigest, source].join(':')).digest('hex').slice(0, 24);
  await mkdir(cache, { recursive: true });
  const electronDirectory = await cachedDirectory('electron-' + key(devDependencies.electron + ':' + electronDigest), async staging => {
    await Promise.all(electronRuntimeFiles.concat('resources').map(relative =>
      cp(path.join(runtime, relative), path.join(staging, relative), { recursive: true })));
    const desktop = path.join(staging, 'Forge.exe');
    await Promise.all([
      cp(electronExecutable, desktop),
      cp(path.join(runtime, 'electron_wer.dll'), path.join(staging, 'Forge_wer.dll')),
    ]);
    await applyWindowsMetadata(version, { desktop });
  });
  const coreDirectory = coreDigest && await cachedDirectory('core-' + key(coreDigest), async staging => {
    const core = path.join(staging, 'forge-core.exe');
    await cp(coreSource, core);
    await applyWindowsMetadata(version, { core });
  });
  return {
    executable: path.join(electronDirectory, 'Forge.exe'),
    core: coreDirectory && path.join(coreDirectory, 'forge-core.exe'),
  };
}

const [windows] = await Promise.all([
  process.platform === 'win32' ? prepareWindowsDesktop() : undefined,
  process.platform === 'win32' && process.arch === 'x64' ? stageXray() : undefined,
  process.platform === 'win32' && process.arch === 'x64'
    ? stageBuiltInComponents(path.join(local, 'builtin-components'), path.join(local, 'component-downloads')) : undefined,
  stageDevelopmentPlayback().catch(error => console.warn('Optional FFmpeg decoder is unavailable:', error.message)),
  process.platform === 'win32' && process.arch === 'x64' && !process.env.FORGE_OBJECT_RUNTIME
    ? stageIntelligenceRuntime().catch(error => console.warn('Local object detection runtime is unavailable:', error.message))
    : undefined,
]);
const [appDirectory = root, ...args] = process.argv.slice(2);
// Keep lazy chunks and the tray page for this process stable while Vite rebuilds dist.
const metadataEnvironment = await developmentMetadataEnvironment();
const localGhostscript = path.join(local, 'vector-tools', 'gs-10.08.0', 'bin', 'gswin64c.exe');
const vectorEnvironment = process.platform === 'win32' && !process.env.FORGE_VECTOR_GHOSTSCRIPT &&
  await stat(localGhostscript).then(info => info.isFile(), () => false)
  ? { FORGE_VECTOR_GHOSTSCRIPT: localGhostscript } : {};
const renderer = await stageDesktopRenderer(path.join(root, 'dist'), cache);
try {
  const child = spawn(windows?.executable ?? electronExecutable, [appDirectory, ...args], {
    stdio: 'inherit',
    env: {
      ...process.env,
      ...metadataEnvironment,
      ...vectorEnvironment,
      ...(windows?.core && { FORGE_DEV_CORE_EXECUTABLE: windows.core }),
      FORGE_DEV_RENDERER_DIR: renderer.directory,
    },
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => resolve(code ?? 1));
  });
} finally {
  await renderer.cleanup();
}
