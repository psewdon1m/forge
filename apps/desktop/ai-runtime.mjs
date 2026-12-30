import path from 'node:path';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import os from 'node:os';

export const installPath =
  process.env.FORGE_AI_RUNTIME ||
  (process.versions.electron && !process.defaultApp
    ? path.join(process.env.LOCALAPPDATA, 'Forge', 'AI')
    : path.resolve(import.meta.dirname, '../../.local/ai-runtime'));
const python = path.join(installPath, 'Scripts', 'python.exe');
export const googleCli = () =>
  existsSync(path.join(installPath, 'agy.exe')) ? path.join(installPath, 'agy.exe') : 'agy';
export function workerEnv() {
  const env = {
    PATH: [path.dirname(python), process.env.PATH].join(path.delimiter),
    PYTHONUTF8: '1',
    PYTHONNOUSERSITE: '1',
    HF_HUB_OFFLINE: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    TOKENIZERS_PARALLELISM: 'false',
    TRANSFORMERS_OFFLINE: '1',
    OPENBLAS_NUM_THREADS: '1',
    OMP_NUM_THREADS: '2',
    OPENCV_IO_ENABLE_OPENEXR: '1',
  };
  for (const k of [
    'SYSTEMROOT',
    'ProgramFiles',
    'WINDIR',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'COMSPEC',
    'PATHEXT',
    'SystemDrive',
  ])
    if (process.env[k]) env[k] = process.env[k];
  return env;
}

export class OfflineTools {
  queue = Promise.resolve();
  closed = false;
  constructor(base = installPath) {
    this.base = base;
    this.python = path.join(base, 'Scripts', 'python.exe');
  }
  installed() {
    return existsSync(this.python);
  }
  submit(input, signal, timeout = 180000) {
    const result = this.queue.then(() => this.request(input, signal, timeout));
    this.queue = result.catch(() => {});
    return result;
  }
  async request(input, signal, timeout) {
    signal?.throwIfAborted();
    if (this.closed || !this.installed()) throw Error('Install the offline perception runtime in Settings.');
    clearTimeout(this.idle);
    if (!this.worker) {
      const worker = spawn(
        this.python,
        ['-I', '-X', 'utf8', '-u', path.join(import.meta.dirname, 'ai-perception.py')],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: this.base, env: workerEnv() }
      );
      worker.stdin.on('error', () => {});
      worker.on('error', () => {});
      worker.once('close', () => {
        if (this.worker === worker) this.worker = null;
      });
      this.worker = worker;
      this.lines = createInterface({ input: worker.stdout, crlfDelay: Infinity });
    }
    const w = this.worker;
    const lines = this.lines;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        if (this.worker === w) this.worker = null;
        w.kill();
        finish(signal?.reason ?? Error('Processing deadline exceeded.'));
      };
      const failure = () => finish(Error('Offline processor stopped.'));
      const receive = (line) => {
        try {
          const reply = JSON.parse(line);
          finish(reply.error ? Error(reply.error) : null, reply.value);
        } catch {
          finish(Error('Invalid processor output.'));
        }
      };
      const timer = setTimeout(cancel, timeout);
      const finish = (err, value) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        w.off('close', failure);
        lines.off('line', receive);
        if (this.worker === w) this.idle = setTimeout(() => this.release(), 120000).unref();
        if (err) reject(err);
        else resolve(value);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      w.once('close', failure);
      lines.once('line', receive);
      w.stdin.write(JSON.stringify(input) + '\n');
    });
  }
  release() {
    clearTimeout(this.idle);
    this.worker?.kill();
    this.worker = null;
  }
  close() {
    this.closed = true;
    this.release();
  }
}

// Sense runs in a private work directory. Only the selected copy is passed.
export async function sense(file, signal, tool = 'sense_open', options = {}) {
  if (!['sense_open', 'look', 'perceive', 'sense_verify_layout', 'sense_verify_timebase'].includes(tool))
    throw Error('Unsupported Sense operation.');
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'forge-sense-'));
  try {
    const binary = path.join(installPath, 'Scripts', 'omni-agent.exe');
    if (!existsSync(binary)) throw Error('Omni Sense is unavailable.');
    const work = path.join(scratch, 'results');
    await mkdir(work);
    const rpc = new LineRpc(binary, ['mcp', '--workdir', work, '--python', python], {
      cwd: scratch,
      env: { ...workerEnv(), PYTHONUTF8: '0' },
      signal,
    });
    try {
      await rpc.mcpInit();
      const reply = await rpc.call('tools/call', { name: tool, arguments: { ...options, path: file } });
      if (reply.isError) throw Error('Sense · ' + reply.content[0]?.text?.slice(0, 600));
      return reply.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text.replaceAll(file, path.basename(file)).replaceAll(scratch, '[workspace]'))
        .join('\n');
    } finally {
      rpc.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
  }
}

export class LineRpc {
  pending = new Map();
  serial = 0;
  constructor(
    bin,
    args,
    {
      cwd,
      env,
      signal,
      event = () => {},
      inbound = async () => {
        throw Error('Action is not allowed.');
      },
    }
  ) {
    signal?.throwIfAborted();
    this.child = spawn(bin, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    this.child.stderr.resume();
    this.child.stdin.on('error', () => {});
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.method && m.id != null) {
        Promise.resolve(inbound(m.method, m.params)).then(
          (result) => this.send({ id: m.id, result }),
          () => this.send({ id: m.id, error: { code: -32000, message: 'Permission denied.' } })
        );
      } else if (m.method) event(m.method, m.params);
      else if (this.pending.has(m.id)) {
        const pending = this.pending.get(m.id);
        this.pending.delete(m.id);
        clearTimeout(pending.timer);
        m.error ? pending.reject(Error(String(m.error.message).slice(0, 400))) : pending.resolve(m.result);
      }
    });
    const stop = () => this.close();
    signal?.addEventListener('abort', stop, { once: true });
    const end = () => {
      signal?.removeEventListener('abort', stop);
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(Error('Connector unavailable or disconnected.'));
      }
      this.pending.clear();
      this.stopped = true;
      this.onStop?.();
    };
    this.child.once('error', end);
    this.child.once('close', end);
  }
  send(packet) {
    if (!this.stopped) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
  }
  call(method, params = {}, timeout = 120000) {
    if (this.stopped) return Promise.reject(Error('Connector unavailable.'));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error('Connector timeout.'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }
  async mcpInit() {
    await this.call('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'Forge', version: '1.0' },
    });
    this.send({ method: 'notifications/initialized' });
  }
  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}

// Workspaces in one desktop profile share a single engine and interactive queue.
const byProfile = new WeakMap();
export class Compute {
  share(profile) {
    if (!byProfile.has(profile)) byProfile.set(profile, new Set());
    this.group = byProfile.get(profile);
    this.group.add(this);
  }
  ownsEngineSample() {
    return !this.group || this.group.values().next().value === this;
  }
  wake() {
    if (!this.group) return this.pump();
    if (this.closed && !this.active.size) this.group.delete(this);
    const next = [...this.group].sort(
      (a, b) => (a.waiting[0]?.queued ?? Infinity) - (b.waiting[0]?.queued ?? Infinity)
    );
    for (const queue of next) queue.pump();
  }
  active = new Map();
  waiting = [];
  paused = false;
  profile = 'Balanced';
  limits = {};
  history = [];
  closed = false;
  configure({ profile = 'Balanced', limits = {}, paused = false }) {
    this.profile = profile;
    this.limits = limits;
    this.paused = paused;
    this.pump();
  }
  pressure(usage = {}) {
    this.usage = usage;
    this.pump();
  }
  reason(priority, gpu = false) {
    const limits = this.profile === 'Custom' ? this.limits : {};
    const rows = Object.values(this.usage ?? {});
    const device = this.usage?.['GPU · system'];
    if (gpu && device) {
      if (device.capacity - device.vram < 256 * 1048576) return 'Waiting for 256 MiB free VRAM';
      if (+limits.vram && device.vram > limits.vram * 1048576) return 'VRAM target exceeded';
    }
    if (priority < 3) return '';
    if (this.paused) return 'Background paused';
    if (os.freemem() < Math.min(2 * 1024 ** 3, os.totalmem() * 0.06)) return 'Waiting for system memory';
    if (+limits.ram && rows.reduce((s, r) => s + (r.ram ?? 0), 0) > limits.ram * 1048576) return 'RAM target exceeded';
    if (+limits.cpu && rows.reduce((s, r) => s + (r.cpu ?? 0), 0) > limits.cpu) return 'CPU target exceeded';
    return '';
  }
  async checkpoint(signal) {
    const job = [...this.active.values()].find((j) => j.ctl.signal === signal);
    if (!job) return;
    while ((job.reason = this.reason(job.priority))) {
      signal.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    signal.throwIfAborted();
  }
  schedule(node, label, priority, task, signal) {
    const ctl = new AbortController();
    const aborted = () => {
      ctl.abort();
      this.pump();
    };
    if (signal?.aborted) ctl.abort();
    else signal?.addEventListener('abort', aborted, { once: true });
    return new Promise((resolve, reject) => {
      this.waiting.push({ id: randomUUID(), node, label, priority, task, resolve, reject, ctl, queued: Date.now() });
      this.pump();
    }).finally(() => signal?.removeEventListener('abort', aborted));
  }
  cancel(id) {
    const job = this.active.get(id) ?? this.waiting.find((j) => j.id === id);
    job?.ctl.abort();
    this.pump();
  }
  close() {
    this.closed = true;
    for (const j of [...this.waiting, ...this.active.values()]) j.ctl.abort();
    this.pump();
    this.wake();
  }
  pump() {
    const parallel =
      { Eco: 1, Balanced: 2, Performance: 4, Custom: Math.min(8, Math.max(1, +this.limits.workers || 2)) }[
        this.profile
      ] ?? 2;
    const rank = (j) => j.priority - Math.floor((Date.now() - j.queued) / 60000);
    this.waiting.sort((a, b) => rank(a) - rank(b));
    for (const j of [...this.waiting]) {
      if (j.ctl.signal.aborted || this.closed) {
        this.waiting.splice(this.waiting.indexOf(j), 1);
        j.reject(new DOMException('Cancelled', 'AbortError'));
        continue;
      }
      j.reason = this.reason(j.priority);
      if (j.reason) continue;
      const count = [...this.active.values()].filter((x) => !x.reason).length;
      if (count >= parallel && !(j.priority === 0 && ![...this.active.values()].some((x) => x.priority === 0)))
        continue;
      const gpuLimit = this.profile === 'Custom' ? Math.max(1, +this.limits.gpuJobs || 1) : 1;
      const queues = this.group ? [...this.group] : [this];
      const concurrent = queues.flatMap((q) => [...q.active.values()]).filter((a) => a.priority === 0).length;
      const limit =
        queues.length > 1
          ? Math.min(...queues.map((q) => (q.profile === 'Custom' ? Math.max(1, +q.limits.gpuJobs || 1) : 1)))
          : gpuLimit;
      if (j.priority === 0 && concurrent >= limit) {
        j.reason = 'Waiting for model slot';
        continue;
      }
      if (
        j.label === 'Development' &&
        this.profile === 'Custom' &&
        [...this.active.values()].filter((a) => a.label === 'Development').length >=
          Math.max(1, +this.limits.network || 2)
      )
        continue;
      this.waiting.splice(this.waiting.indexOf(j), 1);
      this.active.set(j.id, j);
      j.started = Date.now();
      Promise.resolve()
        .then(() => j.task(j.ctl.signal))
        .then(j.resolve, j.reject)
        .finally(() => {
          this.active.delete(j.id);
          this.history.unshift({ node: j.node, label: j.label, elapsed: Date.now() - j.started });
          this.history.length = Math.min(32, this.history.length);
          this.wake();
        });
    }
  }
  state() {
    return {
      profile: this.profile,
      paused: this.paused,
      limits: this.limits,
      history: this.history,
      tasks: [...this.active.values(), ...this.waiting].map(
        ({ id, node, label, started, queued, priority, reason }) => ({
          id,
          node,
          label,
          started,
          queued,
          priority,
          reason,
        })
      ),
    };
  }
}
