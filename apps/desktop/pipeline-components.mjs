import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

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
    title: 'BiRefNet v2', detail: 'Auto Mask · Lite DIS5K', version: 'lite-dis5k-q8-v1', ram: 12,
    terms: 'https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md',
    files: [
      biref('onnx/model_quantized.onnx', 41_714_471, '08a79f86414a7807655ac9e36d89db81aedc0f4e947349a5d8171bfb4a513f5f', 'model.onnx'),
      biref('LICENSE', 1067, 'fd43efe8b6be4ae6fc100a1546bb1427aa082a63e8d06037302988cee7ab5328'),
      biref('LICENSE-DINOv3.md', 7503, '25d122eb8f5b880fd23c736fb6ea8018ee45c12237e00b8a86d14c653904999e'),
    ],
  },
  sam3: {
    title: 'SAM 3', detail: 'Select Object · text and points', version: 'image-onnx-0.7.0-v1', ram: 16,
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
    title: 'Depth Anything V2', detail: 'Parallax · Small Q4', version: 'depth-v2-small-q4-v1', ram: 8,
    terms: 'https://www.apache.org/licenses/LICENSE-2.0',
    files: [
      asset('onnx-community/depth-anything-v2-small', '4472b7362082ad9968fee890ca0f1e5aca36b93d',
        'onnx/model_q4.onnx', 27_404_416, '5d55b02762e1907589158af3e366bd61ddf648155852a07bbf5e3a074639fcf8', 'model.onnx'),
    ],
  },
};

async function matchesDownload(file, destination) {
  const info = await stat(destination).catch(() => undefined);
  if (!info?.isFile() || info.size !== file.size) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(destination)) hash.update(chunk);
  return hash.digest('hex') === file.sha256;
}

async function fixedDownload(file, destination, onBytes) {
  const response = await fetch(file.url, { signal: AbortSignal.timeout(60 * 60_000) });
  if (!response.ok || !response.body) throw new Error('The download source returned HTTP ' + response.status + '.');
  const hash = createHash('sha256');
  let received = 0;
  await pipeline(Readable.fromWeb(response.body), new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > file.size) return callback(new Error('Download exceeds the verified size.'));
      hash.update(chunk);
      onBytes(chunk.length);
      callback(null, chunk);
    },
  }), createWriteStream(destination, { flags: 'wx' }));
  if (received !== file.size || hash.digest('hex') !== file.sha256) {
    throw new Error('The download did not match the verified size and SHA-256.');
  }
}

function run(executable, args, env, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let last = '';
    child.stderr.on('data', chunk => { last = (last + chunk.toString()).slice(-3000); });
    const timer = setTimeout(() => { child.kill(); reject(new Error('The component setup timed out.')); }, timeout);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(last.trim() || 'The component setup exited with code ' + code + '.'));
    });
  });
}

const exists = file => stat(file).then(result => result.isFile(), () => false);
function systemError(entry, free, required) {
  if (process.platform !== 'win32' || process.arch !== 'x64') return 'This component requires Windows x64.';
  if (os.totalmem() < entry.ram * gib * 0.95) return 'This CPU package requires ' + entry.ram + ' GiB of system memory.';
  if (free < required) return 'Free more disk space before installing this component.';
  return undefined;
}

export function pipelineComponents(profile) {
  const root = path.join(profile, 'Pipeline Components');
  const runtime = path.join(root, 'runtime-v1');
  const uvPath = path.join(runtime, 'uv.exe');
  const environment = id => path.join(runtime, id === 'sam3' ? 'sam3' : 'base');
  const python = id => path.join(environment(id), 'Scripts', 'python.exe');
  const runtimeReady = async id => (await exists(python(id))) && (await exists(path.join(environment(id), 'ready')));
  const rootEnv = {
    ...process.env, UV_PYTHON_INSTALL_DIR: path.join(runtime, 'python'), UV_CACHE_DIR: path.join(runtime, 'cache'),
    UV_NO_CONFIG: '1', UV_PYTHON_PREFERENCE: 'only-managed', UV_DEFAULT_INDEX: 'https://pypi.org/simple',
    PYTHONUTF8: '1', PYTHONNOUSERSITE: '1',
  };
  let active;
  const errors = new Map();
  const modelDirectory = (id, entry) => path.join(root, id, entry.version);
  const stagingDirectory = (id, entry) => path.join(path.dirname(modelDirectory(id, entry)), '.incoming-' + entry.version);
  async function bytesNeeded(id, entry) {
    const dir = stagingDirectory(id, entry);
    const sizes = await Promise.all(entry.files.map(async file => {
      const candidate = await stat(path.join(dir, file.name)).catch(() => undefined);
      return candidate?.isFile() && candidate.size === file.size ? 0 : file.size;
    }));
    return sizes.reduce((total, size) => total + size, 0);
  }
  async function installed(id, entry) {
    const dir = modelDirectory(id, entry);
    if (!(await runtimeReady(id))) return false;
    try {
      if ((await readFile(path.join(dir, 'ready'), 'utf8')) !== entry.version) return false;
      const files = await Promise.all(entry.files.map(file => stat(path.join(dir, file.name))));
      return files.every((file, index) => file.isFile() && file.size === entry.files[index].size);
    } catch {
      return false;
    }
  }
  async function status() {
    await mkdir(profile, { recursive: true });
    const disk = await statfs(profile);
    const free = disk.bavail * disk.bsize;
    return Promise.all(Object.entries(catalog).map(async ([id, entry]) => {
      const bytes = entry.files.reduce((total, file) => total + file.size, 0);
      const runtimeNeeded = !(await runtimeReady(id));
      const issue = systemError(entry, free, await bytesNeeded(id, entry) + (runtimeNeeded ? 600 * mib : 64 * mib));
      const ready = await installed(id, entry);
      return {
        id, title: entry.title, detail: entry.detail, bytes, runtimeNeeded, runtimeDiskReserve: runtimeNeeded ? 600 * mib : undefined,
        state: active?.id === id ? active.phase : ready ? 'installed' : issue ? 'unavailable' : errors.has(id) ? 'failed' : 'available',
        message: issue && !ready ? issue : errors.get(id),
        received: active?.id === id ? active.received : undefined,
      };
    }));
  }

  async function prepareRuntime(id) {
    if (await runtimeReady(id)) return;
    const runtimeName = id === 'sam3' ? 'sam3' : 'base';
    await mkdir(runtime, { recursive: true });
    if (!(await exists(uvPath))) {
      const stage = await mkdtemp(path.join(runtime, 'uv-'));
      try {
        const zip = path.join(stage, 'uv.zip');
        await fixedDownload(uv, zip, () => {});
        await run(path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe'),
          ['-xf', zip, '-C', stage, 'uv.exe'], rootEnv, 30_000);
        await rename(path.join(stage, 'uv.exe'), uvPath);
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    }
    const destination = environment(id);
    try {
      await run(uvPath, ['venv', '--clear', '--python', '3.12.12', destination], rootEnv, 5 * 60_000);
      const lock = fileURLToPath(new URL('./pipeline-' + runtimeName + '-requirements.txt', import.meta.url));
      await run(uvPath, ['pip', 'sync', '--python', python(id), '--require-hashes', '--only-binary', ':all:', lock],
        rootEnv, 10 * 60_000);
      await run(python(id), ['-I', '-c', id === 'sam3'
        ? 'import numpy, onnxruntime, PIL, osam' : 'import numpy, onnxruntime, PIL'], rootEnv, 30_000);
      await writeFile(path.join(destination, 'ready'), '1', { flag: 'wx' });
    } catch (error) {
      await rm(destination, { recursive: true, force: true });
      throw error;
    }
  }

  async function install(id) {
    if (typeof id !== 'string' || !Object.hasOwn(catalog, id)) throw new Error('Unknown component.');
    if (active) throw new Error('Wait for the current component installation.');
    const entry = catalog[id];
    const job = { id, phase: 'preparing', received: 0 };
    active = job;
    errors.delete(id);
    try {
      if (await installed(id, entry)) return;
      const disk = await statfs(profile);
      const issue = systemError(entry, disk.bavail * disk.bsize, await bytesNeeded(id, entry) + (await runtimeReady(id) ? 64 : 600) * mib);
      if (issue) throw new Error(issue);
      await prepareRuntime(id);
      const staging = stagingDirectory(id, entry);
      await mkdir(staging, { recursive: true });
      job.phase = 'downloading';
      for (const file of entry.files) {
        const destination = path.join(staging, file.name);
        if (await matchesDownload(file, destination)) { job.received += file.size; continue; }
        const partial = destination + '.part';
        await rm(partial, { force: true });
        await rm(destination, { force: true });
        try {
          await fixedDownload(file, partial, count => { job.received += count; });
          await rename(partial, destination);
        } finally {
          await rm(partial, { force: true });
        }
      }
      job.phase = 'verifying';
      await run(python(id), ['-I', worker, '--probe', id, staging], rootEnv, 4 * 60_000);
      await writeFile(path.join(staging, 'ready'), entry.version);
      const destination = modelDirectory(id, entry);
      await rm(destination, { recursive: true, force: true });
      await rename(staging, destination);
    } catch (error) {
      errors.set(id, error.message);
      throw error;
    } finally {
      active = undefined;
    }
  }

  const terms = id => typeof id === 'string' && Object.hasOwn(catalog, id) ? catalog[id].terms : undefined;
  return { root, worker, status, install, terms };
}
