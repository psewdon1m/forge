import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { apacheLicense, embeddedPython, imageWheels, usdWheel, vocabularyFiles, whisperBinaries, whisperFiles } from './component-sources.mjs';

const worker = fileURLToPath(new URL('./pipeline-component-worker.py', import.meta.url));
const uv = {
  url: 'https://github.com/astral-sh/uv/releases/download/0.13.13/uv-x86_64-pc-windows-msvc.zip',
  size: 15_732_878,
  sha256: 'b656d0fee47bfac6d2656743c74131b248aaadcfa7359fa0b0c05b07d8ed576a',
};
const mib = 1024 ** 2;
const gib = 1024 ** 3;
const asset = (repo, revision, file, size, sha256, name = path.posix.basename(file)) =>
  ({ url: 'https://huggingface.co/' + repo + '/resolve/' + revision + '/' + file, name, size, sha256 });
const biref = (...args) => asset('ZhengPeng7/BiRefNet-V2_lite-DIS5K', '1fc9def7089d25b3507afb96e3f946f202f6e097', ...args);
const sam = (...args) => asset('wkentaro/sam3-onnx-models-v0.7.0', '4a4f8eebd08633b2921458695d6122502d274420', ...args);
const catalog = {
  biRefNetV2: {
    title: 'Foreground separation', detail: 'BiRefNet v2 · Pipeline and Framework', builtIn: true, version: 'lite-dis5k-q8-v1', ram: 12,
    terms: 'https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md',
    files: [
      biref('onnx/model_quantized.onnx', 41_714_471, '08a79f86414a7807655ac9e36d89db81aedc0f4e947349a5d8171bfb4a513f5f', 'model.onnx'),
      biref('LICENSE', 1067, 'fd43efe8b6be4ae6fc100a1546bb1427aa082a63e8d06037302988cee7ab5328'),
      biref('LICENSE-DINOv3.md', 7503, '25d122eb8f5b880fd23c736fb6ea8018ee45c12237e00b8a86d14c653904999e'),
    ],
  },
  sam3: {
    title: 'Object masks from text and points', detail: 'SAM 3 · Pipeline', version: 'image-onnx-0.7.0-v1', ram: 16,
    terms: 'https://github.com/facebookresearch/sam3/blob/main/LICENSE',
    files: [
      sam('sam3_image_encoder.onnx', 1_858_557_633, '7431ce5878b54885a59a48af08739de927793d0c9e8acc368924b2b7b1e919da'),
      sam('sam3_language_encoder.onnx', 1_616_452_586, '1f92c701be59c060182cc62ea5653e4c4c3cfc4a13835ea9db6d669267ecd063'),
      sam('sam3_decoder.onnx', 129_884_429, '0a5e517a950abbe42133a8f57b9d16184a939803fe249014afb7e02472ebd20e'),
      sam('sam3_point_decoder.onnx', 17_915_840, 'b216df022f3767a1d9c3252902368a653ba9a2a14be3db7f85720dd27cabdd61'),
      sam('LICENSE', 7353, '4dea99bfaa016e21bc860d73f344236bd1e5c4977d1a9a8fd32f822b500ae1be'),
    ],
  },
  parallax: {
    title: 'Depth estimation for parallax', detail: 'Depth Anything V2 · Pipeline', builtIn: true, version: 'depth-v2-small-q4-v1', ram: 8,
    terms: 'https://www.apache.org/licenses/LICENSE-2.0',
    files: [
      asset('onnx-community/depth-anything-v2-small', '4472b7362082ad9968fee890ca0f1e5aca36b93d',
        'onnx/model_q4.onnx', 27_404_416, '5d55b02762e1907589158af3e366bd61ddf648155852a07bbf5e3a074639fcf8', 'model.onnx'),
      apacheLicense,
    ],
  },
  owlVit: { title: 'Find objects by description', detail: 'OWL-ViT · Metadata Inspection', version: 'owlvit-q8-v1', ram: 8,
    terms: 'https://huggingface.co/Xenova/owlvit-base-patch32', files: vocabularyFiles,
    installedFiles: ['owlvit.onnx', 'tokenizer.json', 'tokenizer_config.json', 'tokenizers/package.json'] },
  whisper: { title: 'Local speech transcription', detail: 'Whisper · Metadata Inspection and Research', version: 'whisper-tiny-v1', ram: 8,
    terms: 'https://github.com/ggml-org/whisper.cpp/blob/v1.8.3/LICENSE', files: whisperFiles,
    installedFiles: ['ggml-tiny.bin', ...whisperBinaries] },
  openUsd: { title: 'Binary USD support', detail: 'OpenUSD · Metadata Cleaner', version: 'openusd-26.8-v1', ram: 8,
    terms: 'https://github.com/PixarAnimationStudios/OpenUSD/blob/v26.08/LICENSE.txt', files: [embeddedPython, usdWheel],
    installedFiles: ['python.exe', 'python313._pth', 'sitecustomize.py', 'Lib/site-packages/pxr/__init__.py'] },
};
const providers = ['github.com', 'githubusercontent.com', 'huggingface.co', 'hf.co', 'python.org', 'pythonhosted.org', 'npmjs.org', 'apache.org'];
const bundledIds = Object.keys(catalog).filter(id => catalog[id].builtIn);
const exists = file => stat(file).then(result => result.isFile(), () => false);
const stamp = path.join('runtime-v1', 'base', 'ready');

export function componentCatalog() {
  return Object.entries(catalog).map(([id, { title, version, builtIn, files }]) => ({ id, title, version, builtIn, files }));
}

function digestFor(file) {
  return file.sha512 ? [createHash('sha512'), 'base64', file.sha512] : [createHash('sha256'), 'hex', file.sha256];
}

async function matchesDownload(file, destination, signal) {
  const info = await stat(destination).catch(() => undefined);
  if (!info?.isFile() || info.size !== file.size) return false;
  const [hash, encoding, expected] = digestFor(file);
  for await (const chunk of createReadStream(destination, { signal })) hash.update(chunk);
  return hash.digest(encoding) === expected;
}

async function fixedDownload(file, destination, onBytes, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60 * 60_000)]);
  let url = new URL(file.url);
  for (let hop = 0; hop < 8; hop++) {
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !providers.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) {
      throw new Error('The component source redirected outside the verified providers.');
    }
    const response = await fetch(url, { signal: deadline, redirect: 'manual' });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('location');
      await response.body?.cancel();
      if (!next) throw new Error('The component source returned an empty redirect.');
      url = new URL(next, url);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw new Error('The download source returned HTTP ' + response.status + '.');
    }
    const [hash, encoding, expected] = digestFor(file);
    let received = 0;
    await pipeline(Readable.fromWeb(response.body), new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > file.size) return callback(new Error('Download exceeds the verified size.'));
        hash.update(chunk);
        onBytes(chunk.length);
        callback(null, chunk);
      },
    }), createWriteStream(destination, { flags: 'wx' }), { signal: deadline });
    if (received !== file.size || hash.digest(encoding) !== expected) {
      throw new Error('The download did not match the verified size and checksum.');
    }
    return;
  }
  throw new Error('Too many component download redirects.');
}

async function stageDownloads(files, directory, onBytes, signal) {
  await mkdir(directory, { recursive: true });
  for (const file of files) {
    signal.throwIfAborted();
    const destination = path.join(directory, file.name);
    if (await matchesDownload(file, destination, signal)) { onBytes(file.size); continue; }
    const partial = destination + '.part';
    await rm(partial, { force: true });
    await rm(destination, { force: true });
    try {
      await fixedDownload(file, partial, onBytes, signal);
      signal.throwIfAborted();
      await rename(partial, destination);
    } finally {
      await rm(partial, { force: true });
    }
  }
}

function run(executable, args, timeout, { env = process.env, signal } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let last = '';
    let failure;
    child.stderr.on('data', chunk => { last = (last + chunk.toString()).slice(-3000); });
    const kill = error => { failure = error; child.kill(); };
    const abort = () => kill(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => kill(new Error('The component setup timed out.')), timeout);
    child.once('error', error => { failure ??= error; });
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (code === 0) resolve();
      else reject(new Error(last.trim() || 'The component setup exited with code ' + code + '.'));
    });
  });
}

const systemTar = () => path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe');
const offlineArchive = 'forge-components.tar.gz';

function extract(directory, archive, signal, members = [], strip = false) {
  return run(systemTar(),
    ['-xf', archive, '-C', directory, ...(strip ? ['--strip-components', '1'] : []), ...members], 60_000, { signal });
}

async function portablePython(destination, archiveDirectory, wheels, signal) {
  const packages = path.join(destination, 'Lib', 'site-packages');
  await mkdir(packages, { recursive: true });
  await extract(destination, path.join(archiveDirectory, embeddedPython.name), signal);
  for (const wheel of wheels) await extract(packages, path.join(archiveDirectory, wheel.name), signal);
  await writeFile(path.join(destination, 'python313._pth'), 'python313.zip\n.\nLib\\site-packages\nimport site\n');
}

const builtInPython = root => path.join(root, 'runtime-v1', 'base', 'python.exe');
const dictionary = (root, id) => path.join(root, id, catalog[id].version);
const skipProgress = () => {};

async function modelFilesReady(id, root) {
  const target = dictionary(root, id);
  try {
    if ((await readFile(path.join(target, 'ready'), 'utf8')) !== catalog[id].version) return false;
    const files = await Promise.all(catalog[id].files.map(file => stat(path.join(target, file.name))));
    return files.every((file, index) => file.isFile() && file.size === catalog[id].files[index].size);
  } catch {
    return false;
  }
}

async function builtInReady(destination) {
  const files = await Promise.all([
    exists(path.join(destination, stamp)), exists(builtInPython(destination)),
    ...bundledIds.map(id => modelFilesReady(id, destination)),
  ]);
  return files.every(Boolean);
}

export async function packageBuiltInComponents(bin, cache) {
  // Windows DLL loading needs a short path while probing the bundled runtime.
  const build = await mkdtemp(path.join(os.tmpdir(), 'forge-components-'));
  try {
    const staging = await stageBuiltInComponents(path.join(build, 'files'), cache);
    // Keep the expanded outer package compatible with the existing updater's archive limits.
    const ffprobe = path.join(bin, 'metadata-tools', 'ffprobe.exe');
    await copyFile(ffprobe, path.join(staging, 'ffprobe.exe'));
    await run(systemTar(), ['-czf', path.join(bin, offlineArchive), '-C', staging, '.'], 180_000);
    await rm(ffprobe);
  } finally {
    await rm(build, { recursive: true, force: true });
  }
}

export async function prepareBuiltInComponents(bin) {
  const destination = path.join(bin, 'forge-components');
  const ffprobe = path.join(bin, 'metadata-tools', 'ffprobe.exe');
  if (await builtInReady(destination) && await exists(ffprobe)) return false;
  const stage = await mkdtemp(path.join(bin, '.offline-components-'));
  try {
    await extract(stage, path.join(bin, offlineArchive));
    if (!await builtInReady(stage) || !await exists(path.join(stage, 'ffprobe.exe'))) {
      throw new Error('The built-in Forge component archive is incomplete.');
    }
    if (!await exists(ffprobe)) await rename(path.join(stage, 'ffprobe.exe'), ffprobe);
    else await rm(path.join(stage, 'ffprobe.exe'));
    if (!await builtInReady(destination)) await rename(stage, destination);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return true;
}

export async function stageBuiltInComponents(destination, cache) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Built-in components require Windows x64.');
  if (await builtInReady(destination)) return destination;
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const work = await mkdtemp(path.join(parent, '.builtin-components-'));
  const staging = path.join(work, 'payload');
  const previous = path.join(work, 'previous');
  const signal = AbortSignal.timeout(20 * 60_000);
  let restoreNeeded = false;
  try {
    const pythonCache = path.join(cache, 'python');
    await stageDownloads([embeddedPython, ...imageWheels], pythonCache, skipProgress, signal);
    const runtime = path.dirname(builtInPython(staging));
    await portablePython(runtime, pythonCache, imageWheels, signal);
    for (const id of bundledIds) {
      const entry = catalog[id];
      const source = path.join(cache, id, entry.version);
      await stageDownloads(entry.files, source, skipProgress, signal);
      const target = dictionary(staging, id);
      await mkdir(target, { recursive: true });
      for (const file of entry.files) await copyFile(path.join(source, file.name), path.join(target, file.name));
      await run(builtInPython(staging), ['-I', '-B', worker, '--probe', id, target], 4 * 60_000, { signal });
      await writeFile(path.join(target, 'ready'), entry.version);
    }
    await writeFile(path.join(staging, stamp), '1');
    if (await builtInReady(destination)) return destination;
    if (await exists(path.join(destination, stamp))) {
      await rename(destination, previous);
      restoreNeeded = true;
    }
    await rename(staging, destination);
    restoreNeeded = false;
    return destination;
  } finally {
    if (restoreNeeded) await rename(previous, destination);
    await rm(work, { recursive: true, force: true });
  }
}

function systemError(entry, free, required) {
  if (process.platform !== 'win32' || process.arch !== 'x64') return 'This component requires Windows x64.';
  if (entry === catalog.sam3 && os.totalmem() < entry.ram * gib * 0.95) return 'This CPU package requires ' + entry.ram + ' GiB of system memory.';
  if (free < required) return 'Free more disk space before installing this component.';
  return undefined;
}

export function componentRequired(id) {
  return Object.assign(new Error('Install ' + catalog[id].title + ' in Settings → Components.'), {
    code: 'COMPONENT_REQUIRED', component: id,
  });
}

export function pipelineComponents(profile, builtInRoot) {
  const root = path.join(profile, 'Pipeline Components');
  const runtime = path.join(root, 'runtime-v1');
  const uvPath = path.join(runtime, 'uv.exe');
  const samRuntime = path.join(runtime, 'sam3');
  const samPython = path.join(samRuntime, 'Scripts', 'python.exe');
  const rootEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:UV_|PIP_|PYTHON)/i.test(name))),
    UV_PYTHON_INSTALL_DIR: path.join(runtime, 'python'), UV_CACHE_DIR: path.join(runtime, 'cache'),
    UV_NO_CONFIG: '1', UV_PYTHON_PREFERENCE: 'only-managed', UV_DEFAULT_INDEX: 'https://pypi.org/simple',
    PYTHONUTF8: '1', PYTHONNOUSERSITE: '1',
  };
  const operations = new Map();
  const errors = new Map();
  const consumers = new Map();
  const known = id => typeof id === 'string' && Object.hasOwn(catalog, id);
  const directory = id => dictionary(catalog[id].builtIn ? builtInRoot : root, id);
  const stagingDirectory = id => path.join(root, id, '.incoming-' + catalog[id].version);
  async function runtimeReady(id) {
    if (catalog[id].builtIn) {
      return await exists(builtInPython(builtInRoot)) && await exists(path.join(builtInRoot, stamp));
    }
    if (id !== 'sam3') return true;
    return await exists(samPython) && await exists(path.join(samRuntime, 'ready'));
  }

  async function installed(id) {
    if (!known(id) || operations.get(id)?.phase === 'removing' || !await runtimeReady(id)) return false;
    const entry = catalog[id];
    if (!entry.installedFiles) return modelFilesReady(id, entry.builtIn ? builtInRoot : root);
    const target = directory(id);
    const version = await readFile(path.join(target, 'ready'), 'utf8').catch(() => undefined);
    return version === entry.version && (await Promise.all(entry.installedFiles.map(name => exists(path.join(target, name))))).every(Boolean);
  }

  async function remainingBytes(id) {
    const sizes = await Promise.all(catalog[id].files.map(async file => {
      const candidate = await stat(path.join(stagingDirectory(id), 'downloads', file.name)).catch(() => undefined);
      return candidate?.isFile() && candidate.size === file.size ? 0 : file.size;
    }));
    return sizes.reduce((total, size) => total + size, 0);
  }

  async function status() {
    const disk = await statfs(profile);
    const free = disk.bavail * disk.bsize;
    return Promise.all(Object.entries(catalog).map(async ([id, entry]) => {
      const ready = await installed(id);
      const operation = operations.get(id);
      const remaining = entry.builtIn ? 0 : await remainingBytes(id);
      const downloadExists = !entry.builtIn && !ready
        && await stat(stagingDirectory(id)).then(item => item.isDirectory(), () => false);
      const runtimeNeeded = id === 'sam3' && !await runtimeReady(id);
      const reserve = runtimeNeeded ? 600 * mib : id === 'openUsd' ? 128 * mib : 64 * mib;
      const issue = entry.builtIn
        ? (ready ? undefined : 'The built-in files are missing. Repair this Forge installation.')
        : systemError(entry, free, remaining + reserve);
      return {
        id, title: entry.title, detail: entry.detail, bytes: entry.files.reduce((total, file) => total + file.size, 0),
        minRamGiB: entry.ram, builtIn: Boolean(entry.builtIn), runtimeNeeded, runtimeDiskReserve: runtimeNeeded ? reserve : undefined,
        state: operation?.phase ?? (ready ? 'installed' : issue ? 'unavailable' : errors.has(id) ? 'failed' : 'available'),
        message: issue && !ready ? issue : errors.get(id),
        received: operation?.received,
        hasDownload: !entry.builtIn && !ready && (downloadExists || errors.has(id) || id === 'sam3' && await exists(uvPath)),
      };
    }));
  }

  async function prepareSamRuntime(signal) {
    if (await runtimeReady('sam3')) return;
    await mkdir(runtime, { recursive: true });
    if (!await exists(uvPath)) {
      const temporary = await mkdtemp(path.join(runtime, 'uv-'));
      try {
        const zip = path.join(temporary, 'uv.zip');
        await fixedDownload(uv, zip, skipProgress, signal);
        await extract(temporary, zip, signal, ['uv.exe']);
        await rename(path.join(temporary, 'uv.exe'), uvPath);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    }
    try {
      await run(uvPath, ['venv', '--clear', '--python', '3.12.12', samRuntime], 5 * 60_000, { env: rootEnv, signal });
      const lock = fileURLToPath(new URL('./pipeline-sam3-requirements.txt', import.meta.url));
      await run(uvPath, ['pip', 'sync', '--python', samPython, '--require-hashes', '--only-binary', ':all:', lock],
        10 * 60_000, { env: rootEnv, signal });
      await run(samPython, ['-I', '-c', 'import numpy, onnxruntime, PIL, osam'], 30_000, { signal });
      await writeFile(path.join(samRuntime, 'ready'), '1', { flag: 'wx' });
    } catch (error) {
      await rm(samRuntime, { recursive: true, force: true, maxRetries: 3 });
      throw error;
    }
  }

  async function preparePackage(id, source, destination, signal) {
    await mkdir(destination);
    if (id === 'openUsd') {
      await portablePython(destination, source, [usdWheel], signal);
      const packaged = fileURLToPath(new URL('./openusd-sitecustomize.py', import.meta.url));
      const support = await exists(packaged) ? packaged
        : fileURLToPath(new URL('../../scripts/windows/openusd-sitecustomize.py', import.meta.url));
      await copyFile(support, path.join(destination, 'sitecustomize.py'));
      await run(path.join(destination, 'python.exe'), ['-I', '-c', 'from pxr import Sdf, Usd, UsdGeom; assert Sdf.Layer.CreateAnonymous()'],
        30_000, { signal });
      return;
    }
    if (id === 'whisper') {
      await extract(destination, path.join(source, 'whisper.zip'), signal, whisperBinaries.map(name => 'Release/' + name), true);
      for (const file of whisperFiles.filter(file => file.name !== 'whisper.zip')) {
        await link(path.join(source, file.name), path.join(destination, file.name));
      }
      await run(path.join(destination, 'whisper-cli.exe'), ['--help'], 30_000, { signal });
      return;
    }
    if (id === 'owlVit') {
      for (const file of vocabularyFiles.filter(file => file.name !== 'tokenizers.tgz')) {
        await link(path.join(source, file.name), path.join(destination, file.name));
      }
      const tokenizer = path.join(destination, 'tokenizers');
      await mkdir(tokenizer);
      await extract(tokenizer, path.join(source, 'tokenizers.tgz'), signal, ['package/package.json', 'package/dist', 'package/LICENSE'], true);
      return;
    }
    for (const file of catalog[id].files) await link(path.join(source, file.name), path.join(destination, file.name));
    await run(samPython, ['-I', worker, '--probe', id, destination], 4 * 60_000, { signal });
  }

  async function install(id) {
    if (!known(id) || catalog[id].builtIn) throw new Error('Choose a downloadable component.');
    if (operations.has(id)) throw new Error('Wait for the current operation for this component.');
    const entry = catalog[id];
    const controller = new AbortController();
    const { signal } = controller;
    const job = { id, controller, phase: 'preparing', received: 0 };
    operations.set(id, job);
    errors.delete(id);
    try {
      if (await installed(id)) return;
      const disk = await statfs(profile);
      const reserve = id === 'openUsd' ? 128 : await runtimeReady(id) ? 64 : 600;
      const issue = systemError(entry, disk.bavail * disk.bsize, await remainingBytes(id) + reserve * mib);
      if (issue) throw new Error(issue);
      if (id === 'sam3') await prepareSamRuntime(signal);
      signal.throwIfAborted();
      const staging = stagingDirectory(id);
      const files = path.join(staging, 'downloads');
      const prepared = path.join(staging, 'prepared');
      job.phase = 'downloading';
      await stageDownloads(entry.files, files, count => { job.received += count; }, signal);
      job.phase = 'verifying';
      await rm(prepared, { recursive: true, force: true });
      await preparePackage(id, files, prepared, signal);
      signal.throwIfAborted();
      await writeFile(path.join(prepared, 'ready'), entry.version);
      signal.throwIfAborted();
      job.phase = 'finishing';
      const destination = directory(id);
      await rm(destination, { recursive: true, force: true });
      await rename(prepared, destination);
      await rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    } catch (error) {
      if (!signal.aborted) errors.set(id, error.message);
      throw signal.aborted
        ? Object.assign(new Error('Component installation canceled.'), { code: 'COMPONENT_CANCELED' })
        : error;
    } finally { operations.delete(id); }
  }

  function cancel(id) {
    const job = operations.get(id);
    if (!job || !['preparing', 'downloading', 'verifying'].includes(job.phase)) return;
    job.phase = 'canceling';
    job.controller.abort();
  }

  async function remove(id) {
    if (!known(id) || catalog[id].builtIn) throw new Error('Built-in components are part of Forge.');
    if (operations.has(id) || consumers.get(id)) throw new Error('Wait until this component is idle before removing it.');
    operations.set(id, { phase: 'removing' });
    try {
      await rm(path.join(root, id), { recursive: true, force: true, maxRetries: 3 });
      if (id === 'sam3') {
        await rm(samRuntime, { recursive: true, force: true, maxRetries: 3 });
        // Older profiles can still use this Python cache from a previous Forge version.
        if (!await exists(path.join(runtime, 'base', 'ready'))) {
          for (const directory of [path.join(runtime, 'python'), path.join(runtime, 'cache')]) {
            await rm(directory, { recursive: true, force: true, maxRetries: 3 });
          }
          await rm(uvPath, { force: true });
        }
      }
      errors.delete(id);
    } finally { operations.delete(id); }
  }

  async function track(id, operation) {
    consumers.set(id, (consumers.get(id) ?? 0) + 1);
    try {
      return await operation();
    } finally {
      const remaining = consumers.get(id) - 1;
      if (remaining) consumers.set(id, remaining);
      else consumers.delete(id);
    }
  }

  async function use(id, operation) {
    if (!known(id)) throw new Error('Unknown component.');
    return track(id, async () => {
      if (!await installed(id)) throw componentRequired(id);
      return operation(directory(id));
    });
  }

  const terms = id => known(id) ? catalog[id].terms : undefined;
  async function cutout(source, destination) {
    return use('biRefNetV2', model =>
      run(builtInPython(builtInRoot), ['-I', '-B', worker, '--cutout', 'biRefNetV2', model, source, destination], 120_000));
  }

  return { root, worker, status, install, cancel, remove, installed, use, track, terms, cutout, directory };
}
