import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat, mkdtemp, rm } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import os from 'node:os';
import path from 'node:path';

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

async function interpreter() {
  const folder = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python');
  const versions = path.isAbsolute(folder) ? await readdir(folder).catch(() => []) : [];
  const installed = versions.filter(name => /^Python3\d+$/.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map(name => path.join(folder, name));
  const directories = [...installed, ...(process.env.PATH ?? '').split(path.delimiter)];
  for (const directory of directories) {
    if (!path.isAbsolute(directory) || /[\\/]WindowsApps[\\/]?$/i.test(directory)) continue;
    const file = path.join(directory, 'python.exe');
    if ((await stat(file).catch(() => null))?.isFile()) return file;
  }
}

function execute(executable, root, bytes, signal, update) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-I', '-B', '-u', '-X', 'utf8', '-'], {
      cwd: root, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    let truncated = false;
    let timer;
    let failed = false;
    const flush = code => {
      clearTimeout(timer);
      timer = undefined;
      update((truncated ? '…\n' : '') + output, code);
    };
    const append = text => {
      output += text;
      if (output.length > 65536) {
        output = output.slice(-65536);
        truncated = true;
      }
      timer ??= setTimeout(flush, 80);
    };
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder('utf8');
      stream.on('data', chunk => append(decoder.write(chunk)));
      stream.on('end', () => append(decoder.end()));
    }
    const stop = () => {
      if (!child.pid || child.exitCode !== null) return;
      const taskkill = path.join(process.env.SystemRoot, 'System32', 'taskkill.exe');
      execFile(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 3000 }, () => {
        if (child.exitCode === null) child.kill();
      });
    };
    signal.addEventListener('abort', stop, { once: true });
    child.on('error', () => { failed = true; });
    child.stdin.on('error', () => { failed = true; });
    child.on('close', code => {
      signal.removeEventListener('abort', stop);
      flush(code ?? undefined);
      if (signal.aborted) reject(failure('TERMINAL_STOPPED', 'Stopped'));
      else if (failed) reject(failure('TERMINAL_START', 'Could not start Python or send the script.'));
      else if (code !== 0) reject(failure('TERMINAL_EXIT', 'Python exited with code ' + (code ?? 'unknown') + '.'));
      else resolve('Completed · exit 0');
    });
    child.stdin.end(bytes);
  });
}

export class TerminalRunner {
  #approved = new Map();
  #active = new Map();

  constructor(confirm) {
    this.confirm = confirm;
  }

  get running() { return this.#active.size > 0; }

  async settings() {
    return { executable: await interpreter() };
  }

  stop(projectId, nodeId) {
    const controller = this.#active.get(projectId + ':' + nodeId);
    controller?.abort();
    return Boolean(controller);
  }

  async run({ projectId, nodeId, root, signal, request, link, ready, update, agentApproval }) {
    const key = projectId + ':' + nodeId;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    this.#active.set(key, controller);
    const check = () => {
      if (signal.aborted || controller.signal.aborted) throw failure('TERMINAL_STOPPED', 'Stopped');
    };
    try {
      check();
      if (!link) throw failure('TERMINAL_INPUT', 'Connect one Python file.');
      await ready();
      const page = await request({ kind: 'linkedAssets', targetId: nodeId, linkId: link.id, offset: 0, limit: 1 });
      const file = page.items[0];
      if (page.total !== 1 || file?.format !== 'py') throw failure('TERMINAL_INPUT', 'Connect one Python file.');
      const executable = await interpreter();
      if (!executable) throw failure('TERMINAL_MISSING', 'Install Python 3 and restart Forge.');
      const directory = await mkdtemp(path.join(os.tmpdir(), 'forge-py-'));
      let bytes;
      try {
        const destination = path.join(directory, 'script.py');
        await request({ kind: 'exportLinkedWorkflowFile', targetId: nodeId, linkId: link.id,
          sourceRevision: page.sourceRevision, versionId: file.versionId, destination });
        bytes = await readFile(destination);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
      check();
      const hash = createHash('sha256').update(bytes).digest('hex');
      const identity = JSON.stringify([root, executable, hash]);
      if (agentApproval) {
        if (!agentApproval()) throw failure('TERMINAL_DECLINED', 'Agent access ended');
      } else if (this.#approved.get(key) !== identity) {
        const approved = await this.confirm({ name: file.name, executable, root, hash });
        check();
        if (!approved) throw failure('TERMINAL_DECLINED', 'Execution declined');
        this.#approved.set(key, identity);
      }
      update('');
      return await execute(executable, root, bytes, controller.signal, update);
    } catch (error) {
      check();
      if (error.code?.startsWith('TERMINAL_')) throw error;
      throw failure('TERMINAL_INPUT', 'Could not read the connected Python file.');
    } finally {
      signal.removeEventListener('abort', cancel);
      this.#active.delete(key);
    }
  }
}
