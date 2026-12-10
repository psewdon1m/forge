import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { nativeToolPath } from './native-tool-path.mjs';

const run = promisify(execFile);
const maximumBytes = 512 * 1024 * 1024;

async function publicArchive(url, signal) {
  let location = new URL(url);
  for (let redirects = 0; redirects < 5; redirects++) {
    if (location.protocol !== 'https:' || location.port || location.username || location.password ||
        !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(location.hostname)) {
      throw new Error('Invalid metadata runtime download location');
    }
    const reply = await fetch(location, { redirect: 'manual', signal });
    if ([301, 302, 303, 307, 308].includes(reply.status)) {
      await reply.body?.cancel();
      location = new URL(reply.headers.get('location') ?? '', location);
      continue;
    }
    if (reply.status === 200 && reply.body) return reply.body;
    await reply.body?.cancel();
    throw new Error('Metadata runtime download returned HTTP ' + reply.status);
  }
  throw new Error('Too many metadata runtime download redirects');
}

export function metadataRuntime(resourcesPath, version, onPreparation = () => {}, onReady = () => {}) {
  const bin = path.join(resourcesPath, 'bin');
  const directory = path.join(bin, 'metadata-tools', 'file-intelligence');
  let pending;
  let state = 'checking';
  let failureCode;

  async function prepare() {
    const descriptor = await readFile(path.join(bin, 'metadata-runtime.json'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (descriptor === undefined) {
      state = 'notIncluded';
      return;
    }
    const data = JSON.parse(descriptor);
    if (data.schemaVersion !== 1 || data.version !== version || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version) ||
        !/^[a-f0-9]{40}$/.test(data.commitSha) || !/^[a-f0-9]{64}$/.test(data.sha256) ||
        !Number.isSafeInteger(data.bytes) || data.bytes < 1 || data.bytes > maximumBytes) {
      throw new Error('Invalid signed metadata runtime descriptor');
    }
    if (await readFile(path.join(directory, '.forge-runtime.json'), 'utf8').catch(() => undefined) === descriptor) {
      state = 'ready';
      return;
    }
    state = 'preparing';
    failureCode = 'METADATA_RUNTIME_DOWNLOAD';
    const temporary = await mkdtemp(path.join(tmpdir(), 'forge-metadata-'));
    try {
      const name = 'forge-' + version + '-metadata-windows-x64.zip';
      const archive = path.join(temporary, name);
      const endpoint = 'https://github.com/psewdon1m/forge/releases/download/forge-v' + version + '/' + name;
      let received = 0;
      const cap = new Transform({
        transform(chunk, _encoding, done) {
          received += chunk.length;
          if (received > data.bytes) return done(new Error('Metadata runtime exceeds the signed size'));
          done(null, chunk);
        },
      });
      const signal = AbortSignal.timeout(9 * 60_000);
      await pipeline(Readable.fromWeb(await publicArchive(endpoint, signal)), cap, createWriteStream(archive, { flags: 'wx' }), { signal });
      if (received !== data.bytes) throw new Error('Metadata runtime download is incomplete');
      failureCode = 'METADATA_RUNTIME_INSTALL';
      await run(nativeToolPath(path.join(resourcesPath, '..', 'forge-update-helper.exe')), ['install-metadata-runtime', archive], {
        windowsHide: true, timeout: 180_000, maxBuffer: 64 * 1024,
      });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
    state = 'ready';
  }

  return {
    directory,
    status() { return { state }; },
    ensure() {
      if (pending) return pending;
      state = 'checking';
      failureCode = undefined;
      const started = performance.now();
      pending = prepare().then(() => {
        if (failureCode) onPreparation({ duration: performance.now() - started });
        if (state === 'ready') onReady();
      }, error => {
        state = 'unavailable';
        pending = undefined;
        onPreparation({ errorCode: failureCode ?? 'METADATA_RUNTIME_DESCRIPTOR', duration: performance.now() - started });
        throw error;
      });
      return pending;
    },
  };
}
