import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const run = promisify(execFile);
const limit = 128 * 1024 * 1024;
const companionTypes = new Map([
  ['.bin', 'application/octet-stream'], ['.mtl', 'text/plain'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'],
  ['.tga', 'application/octet-stream'], ['.dds', 'application/octet-stream'],
  ['.usd', 'application/octet-stream'], ['.usda', 'application/octet-stream'], ['.usdc', 'application/octet-stream'], ['.usdz', 'application/octet-stream'],
]);
const frameName = /^frame-(0|[1-9]\d{0,2})\.glb$/;

async function findBlender() {
  const exe = process.platform === 'win32' ? 'blender.exe' : 'blender';
  const configured = process.env.FORGE_BLENDER;
  const programFiles = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Blender Foundation');
  const installations = process.platform === 'win32' ? await readdir(programFiles).catch(() => []) : [];
  const candidates = [configured, ...installations.sort().reverse().map(name => path.join(programFiles, name, exe)),
    ...(process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute).map(directory => path.join(directory, exe))];
  for (const file of candidates) {
    if (file && path.isAbsolute(file) && await stat(file).then(info => info.isFile(), () => false)) return file;
  }
}

async function bakeAlembic(copy, thumbnail) {
  const executable = await findBlender();
  if (!executable) throw new Error('Install Blender or set FORGE_BLENDER to preview Alembic files.');
  const script = fileURLToPath(new URL('./alembic-preview.py', import.meta.url));
  const { SystemRoot, WINDIR } = process.env;
  await run(executable, ['--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1',
    '--python', script, '--', copy.file, copy.directory, thumbnail ? 'thumbnail' : 'viewer'],
  { cwd: copy.directory, env: { SystemRoot, WINDIR, TEMP: copy.directory, TMP: copy.directory },
    windowsHide: true, timeout: 120_000, maxBuffer: 512 * 1024 }).catch(error => {
    const limits = String(error.stderr ?? '').match(/Alembic preview (?:supports up to 240 frames|exceeds the geometry cache limit)/);
    throw new Error(limits?.[0] ?? 'Blender could not read this Alembic cache.');
  });
  return JSON.parse(await readFile(path.join(copy.directory, 'alembic.json'), 'utf8'));
}

function bakeStep(copy) {
  const output = path.join(copy.directory, 'step-mesh.json');
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./step-preview.cjs', import.meta.url), {
      workerData: { input: copy.file, output }, resourceLimits: { maxOldGenerationSizeMb: 384 },
    });
    const finish = () => clearTimeout(timer);
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error('STEP triangulation exceeded its time limit.'));
    }, 30_000);
    timer.unref();
    worker.once('message', problem => {
      finish();
      if (problem) reject(new Error(problem));
      else resolve(output);
    });
    worker.once('error', error => { finish(); reject(error); });
    worker.once('exit', () => {
      finish();
      reject(new Error('STEP triangulation ended without a result.'));
    });
  });
}

function safeParts(resource) {
  const parts = resource.split('/').map(value => decodeURIComponent(value));
  if (parts.length > 20 || parts.some(part => !part || part.startsWith('.') || /[<>:"/\\|?*\x00-\x1f]/.test(part))) {
    throw new Error('Invalid model resource path.');
  }
  return parts;
}

async function safeFile(root, parts) {
  let file = root;
  for (const part of parts) {
    file = path.join(file, part);
    if ((await lstat(file)).isSymbolicLink()) return;
  }
  const info = await lstat(file);
  if (info.isFile() && info.size <= limit && await realpath(file) === file) return { file, size: info.size };
}

async function checkedFolder(root, parts) {
  let folder = root;
  for (const part of parts) {
    folder = path.join(folder, part);
    await mkdir(folder).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const info = await lstat(folder);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(folder) !== folder) {
      throw new Error('The model resource folder is unavailable.');
    }
  }
  return folder;
}

function gltfCompanions(file, format) {
  if (format === 'glb') {
    if (file.length < 20 || file.toString('ascii', 16, 20) !== 'JSON') return [];
    file = file.subarray(20, 20 + file.readUInt32LE(12));
  }
  const model = JSON.parse(file.toString('utf8'));
  return [...(model.buffers ?? []), ...(model.images ?? [])].map(resource => resource.uri).filter(uri => typeof uri === 'string');
}

export async function captureModelCompanions(project, source, asset) {
  if (!['obj', 'gltf', 'glb', 'usd', 'fbx'].includes(asset.format)) return;
  if (!/^[a-f0-9-]{36}$/i.test(asset.versionId) || (await stat(source)).size > limit) return;
  const sourceRoot = await realpath(path.dirname(source));
  const projectRoot = await realpath(project);
  const relative = path.relative(projectRoot, sourceRoot);
  if (!relative || (!relative.startsWith('..') && !path.isAbsolute(relative))) return;
  const file = await readFile(source);
  const references = asset.format === 'gltf' || asset.format === 'glb' ? gltfCompanions(file, asset.format)
    : asset.format === 'obj' ? [...file.toString('utf8').matchAll(/^\s*mtllib[ \t]+([^\r\n]+)$/gm)].map(match => match[1].trim())
    : asset.format === 'usd' && file.subarray(0, 5).toString() === '#usda'
      ? [...file.toString('utf8').matchAll(/@([^@\r\n]+)@/g)].map(match => match[1])
      : asset.format === 'fbx' && !file.subarray(0, 21).toString().startsWith('Kaydara FBX Binary')
        ? [...file.toString('utf8').matchAll(/RelativeFilename:\s*"([^"\r\n]+)"/gi)].map(match => match[1].replaceAll('\\','/'))
        : [];
  let remaining = limit;
  const seen = new Set();
  for (const reference of references) {
    if (seen.size >= 256) break;
    try {
      const parts = safeParts(reference);
      const name = parts.join('/');
      const extension = path.extname(name).toLowerCase();
      if (seen.has(name) || !companionTypes.has(extension)) continue;
      seen.add(name);
      const companion = await safeFile(sourceRoot, parts);
      if (!companion || companion.size > remaining) continue;
      const target = await checkedFolder(projectRoot, ['.model-assets', asset.versionId, ...parts.slice(0, -1)]);
      await copyFile(companion.file, path.join(target, parts.at(-1)), constants.COPYFILE_EXCL).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
      remaining -= companion.size;
      if (extension === '.mtl' && companion.size <= 1024 * 1024) {
        const material = await readFile(companion.file, 'utf8');
        const parent = parts.slice(0, -1);
        for (const match of material.matchAll(/^\s*(?:map_\w+|bump|disp|decal)\s+([^\r\n]+)$/gim)) {
          const value = match[1].trim();
          const texture = value.startsWith('-') ? value.split(/\s+/).at(-1) : value.replace(/^"(.*)"$/, '$1');
          references.push([...parent, texture].join('/'));
        }
      }
    } catch {
      // A missing or invalid companion must not invalidate the imported model.
    }
  }
}

export class ModelPreview {
  #entries = new Map();
  #discard;

  constructor(discard) {
    this.#discard = discard;
  }

  async present(copy, details, root, thumbnail) {
    const id = randomUUID();
    const animation = details.format === 'abc' ? await bakeAlembic(copy, thumbnail) : undefined;
    if (details.format === 'step') copy = { ...copy, file: await bakeStep(copy) };
    const name = animation ? 'frame-0.glb' : details.name;
    if (typeof name !== 'string' || name !== path.basename(name)) throw new Error('Invalid model name.');
    const location = details.relativePath.split('/');
    // Managed external imports contain the model itself. Project-relative models can read companion files in their own folder.
    const folder = location[0] === 'assets' ? undefined : path.resolve(root, ...location.slice(0, -1));
    const timer = setTimeout(() => { void this.release(id); }, 30 * 60_000);
    timer.unref();
    const project = await realpath(root);
    this.#entries.set(id, { copy, root: project, folder, name, animation, timer,
      captured: path.join(project, '.model-assets', details.versionId) });
    const base = 'forge-video://model/' + id + '/';
    return { id, src: base + encodeURIComponent(name), base, animation };
  }

  async response(request) {
    const [, id, ...resource] = new URL(request.url).pathname.split('/');
    const entry = this.#entries.get(id);
    if (request.method !== 'GET' || !entry) return new Response(null, { status: 404 });
    try {
      const parts = safeParts(resource.join('/'));
      const name = parts.join('/');
      let file;
      let mime = 'application/octet-stream';
      if (entry.animation && frameName.test(name) && Number(name.slice(6, -4)) < entry.animation.count) {
        file = path.join(entry.copy.directory, name);
      } else if (!entry.animation && name === entry.name) {
        file = entry.copy.file;
      } else {
        mime = companionTypes.get(path.extname(name).toLowerCase());
        if (!mime) return new Response(null, { status: 404 });
        for (const folder of [entry.captured, entry.folder]) {
          if (!folder) continue;
          const relative = path.relative(entry.root, path.resolve(folder, ...parts));
          if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
          const companion = await safeFile(entry.root, relative.split(path.sep)).catch(() => undefined);
          if (companion) { file = companion.file; break; }
        }
        if (!file) return new Response(null, { status: 404 });
      }
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > limit) return new Response(null, { status: 404 });
      return new Response(Readable.toWeb(createReadStream(file)), { headers: {
        'content-type': mime, 'content-length': String(info.size), 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff',
      } });
    } catch {
      return new Response(null, { status: 404 });
    }
  }

  async release(id) {
    const entry = this.#entries.get(id);
    if (!entry) return;
    this.#entries.delete(id);
    clearTimeout(entry.timer);
    await this.#discard(entry.copy.directory);
  }

  async clear() {
    await Promise.allSettled([...this.#entries.keys()].map(id => this.release(id)));
  }
}
