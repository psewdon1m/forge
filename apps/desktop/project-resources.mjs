import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const diskInterval = 30_000;
const minimumSampleInterval = 1_000;

export class ProjectResources {
  #executable;
  #project;

  constructor(executable) {
    this.#executable = executable;
  }

  bind(id, directory) {
    if (this.#project?.id === id && this.#project.directory === directory) return;
    this.clear();
    this.#project = { id, directory, abort: new AbortController(), disk: null, diskDue: 0, diskTask: null,
      previous: null, sampleTask: null, lastSample: null };
  }

  clear() {
    this.#project?.abort.abort();
    this.#project = undefined;
  }

  async read(id, processIds) {
    const project = this.#project;
    if (!project || project.id !== id) return null;
    if (process.platform !== 'win32') return { cpuPercent: null, ramBytes: null, disk: null };
    const now = performance.now();
    if (!project.diskTask && now >= project.diskDue) {
      project.diskTask = this.#probe(project, '--project-disk', [project.directory], 120_000)
        .then(value => { project.disk = value; })
        .finally(() => {
          project.diskDue = performance.now() + diskInterval;
          project.diskTask = null;
        });
    }
    if (!project.lastSample || now - project.lastSample.at >= minimumSampleInterval) {
      project.sampleTask ??= this.#readProcesses(project, processIds).finally(() => { project.sampleTask = null; });
      await project.sampleTask;
    }
    if (this.#project !== project) return null;
    return { cpuPercent: project.lastSample?.cpuPercent ?? null, ramBytes: project.lastSample?.ramBytes ?? null, disk: project.disk };
  }

  async #readProcesses(project, ids) {
    const pids = [...new Set(ids.filter(pid => Number.isInteger(pid) && pid > 0))];
    const processes = pids.length ? await this.#probe(project, '--project-processes', pids.map(String), 2_000) : null;
    const at = performance.now();
    const elapsed = at - (project.lastSample?.at ?? at);
    const samples = new Map(processes?.map(process => [process.pid + ':' + process.created, process.cpuTicks]));
    let ticks = 0;
    let comparable = false;
    if (project.previous && elapsed > 0 && elapsed <= 10_000) {
      for (const [id, value] of samples) {
        const earlier = project.previous.get(id);
        if (earlier === undefined || value < earlier) continue;
        ticks += value - earlier;
        comparable = true;
      }
    }
    const memory = (processes ?? []).filter(process => process.residentBytes !== null);
    project.previous = samples;
    project.lastSample = {
      at,
      // CPU timers are in 100 ns units. Report the share of total logical CPU capacity.
      cpuPercent: comparable ? Math.min(100, ticks / (elapsed * 100 * availableParallelism())) : null,
      ramBytes: memory.length ? memory.reduce((total, process) => total + process.residentBytes, 0) : null,
    };
  }

  async #probe(project, mode, args, timeout) {
    try {
      const { stdout } = await execute(this.#executable, [mode, ...args], {
        signal: project.abort.signal, timeout, windowsHide: true, maxBuffer: 256 * 1024,
      });
      return JSON.parse(stdout);
    } catch {
      return null;
    }
  }
}
