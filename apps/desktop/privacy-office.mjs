import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { ensureReleasedOfficeImage, releasedOfficeRuntime } from './office-release.mjs';

const dockerHost = 'npipe:////./pipe/dockerDesktopLinuxEngine';
const maxPdfBytes = 128 * 1024 * 1024;
const execute = promisify(execFile);

export function officeInput(format) {
  return ['xlsx', 'pptx', 'odt'].includes(format);
}

function officeError(code, message) {
  return Object.assign(new Error(message), { code });
}

function unavailable() {
  return officeError('REDACTION_OFFICE_RUNTIME_UNAVAILABLE', 'The pinned private Office renderer is unavailable on this computer.');
}

export function officeRuntimeDigest() {
  if (process.versions.electron && !process.defaultApp) {
    const runtime = releasedOfficeRuntime(process.resourcesPath);
    if (!runtime) throw unavailable();
    return runtime.sha256;
  }
  const image = process.env.FORGE_PRIVACY_OFFICE_IMAGE_ID;
  if (process.platform !== 'win32' || !/^sha256:[a-f0-9]{64}$/.test(image ?? '')) throw unavailable();
  return image.slice(7);
}

export async function renderOfficeInContainer(format, input, destination, runtimeDigest, deadline) {
  deadline?.throwIfAborted();
  if (!officeInput(format) || runtimeDigest !== officeRuntimeDigest()) throw unavailable();
  const programs = process.env.ProgramFiles;
  const command = programs && path.join(programs, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe');
  if (!command || !path.isAbsolute(command) || !existsSync(command)) throw unavailable();
  const name = `forge-privacy-office-${randomUUID()}`;
  const client = ['--host', dockerHost, '--config', path.join(path.dirname(destination), '.office-client')];
  const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR };
  let image = runtimeDigest;
  if (process.versions.electron && !process.defaultApp) {
    const runtime = releasedOfficeRuntime(process.resourcesPath);
    if (runtime?.sha256 !== runtimeDigest) throw unavailable();
    try { image = await ensureReleasedOfficeImage(command, client, env, runtime); }
    catch { throw unavailable(); }
  }
  deadline?.throwIfAborted();
  const args = [...client, 'run', '--name', name, '--rm', '--interactive', '--pull', 'never',
    '--network', 'none', '--ipc', 'none', '--read-only', '--user', '65532:65532', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '96', '--memory', '768m', '--memory-swap', '768m',
    '--cpus', '1.5', '--ulimit', 'fsize=134217728:134217728', '--log-driver', 'none',
    '--tmpfs', '/work:rw,noexec,nosuid,nodev,size=256m,mode=1777', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777',
    '--init', `sha256:${image}`, format];
  const processControl = new AbortController();
  const signal = deadline ? AbortSignal.any([deadline, processControl.signal]) : processControl.signal;
  const child = spawn(command, args, { env, signal, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const timeout = setTimeout(() => processControl.abort(), 60_000);
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  const hash = createHash('sha256');
  let size = 0;
  let prefix = Buffer.alloc(0);
  const checked = new Transform({ transform(chunk, _encoding, done) {
    size += chunk.length;
    if (size > maxPdfBytes) {
      done(officeError('LIMIT', 'The Office preview exceeds the size limit.'));
      processControl.abort();
      return;
    }
    if (prefix.length < 5) prefix = Buffer.concat([prefix, chunk.subarray(0, 5 - prefix.length)]);
    hash.update(chunk);
    done(null, chunk);
  } });
  let completed = false;
  try {
    const [result, sent, saved] = await Promise.allSettled([
      exit,
      pipeline(Readable.from([input]), child.stdin, { signal }),
      pipeline(child.stdout, checked, createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal }),
    ]);
    if (result.value === 125 || result.value === 126 || result.value === 127 || result.reason?.code === 'ENOENT') throw unavailable();
    if (saved.reason?.code === 'LIMIT' || result.value === 21 || result.value === 23) throw officeError('LIMIT', 'The Office document exceeds the rendering limit.');
    if (result.value !== 0 || sent.status !== 'fulfilled' || saved.status !== 'fulfilled' || prefix.toString('ascii') !== '%PDF-') {
      throw officeError('REDACTION_OFFICE_CONVERSION', 'The isolated Office renderer could not produce a complete preview.');
    }
    completed = true;
    return hash.digest('hex');
  } finally {
    clearTimeout(timeout);
    if (!completed) {
      // Only address the operation's own disposable container. The daemon may
      // have already removed it or may be unavailable.
      await execute(command, [...client, 'rm', '--force', name], { env, windowsHide: true, timeout: 7000 }).catch(() => {});
    }
  }
}
