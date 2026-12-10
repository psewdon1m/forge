import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const folder = 'privacy-work-v1';
const workName = /^(?:work|reap)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const markerName = '.owner.json';
const markerLimit = 160;
const unavailable = () => Object.assign(new Error('The private workspace is unavailable.'), { code: 'PRIVACY_WORK_UNAVAILABLE' });

function sameEntry(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function directoryIdentity(directory) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || path.relative(directory, await realpath(directory))) throw unavailable();
  return info;
}

async function owner(directory) {
  const marker = path.join(directory, markerName);
  const info = await lstat(marker);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > markerLimit) return;
  const file = await open(marker, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!sameEntry(await file.stat(), info)) return;
    const bytes = Buffer.alloc(markerLimit + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > markerLimit) return;
    const value = JSON.parse(bytes.toString('utf8', 0, bytesRead));
    if (value?.version === 1 && Object.keys(value).length === 2 && Number.isSafeInteger(value.pid)
        && value.pid > 0 && value.pid <= 0x7fffffff) return value.pid;
  } finally { await file.close(); }
}

function exited(pid) {
  try { process.kill(pid, 0); }
  catch (error) { return error.code === 'ESRCH'; }
  return false;
}

export class PrivacyWork {
  #profile;
  constructor(profile) { this.#profile = profile; }

  async #base() {
    await mkdir(this.#profile, { recursive: true, mode: 0o700 });
    const profile = await realpath(this.#profile);
    const base = path.join(profile, folder);
    await mkdir(base, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    await directoryIdentity(base);
    return base;
  }

  async start() {
    const base = await this.#base();
    for (const name of await readdir(base)) {
      if (workName.test(name)) await this.#discard(base, name, exited).catch(() => {});
    }
    return base;
  }

  async create() {
    const base = await this.#base();
    const name = `work-${randomUUID()}`;
    const directory = path.join(base, name);
    await mkdir(directory, { mode: 0o700 });
    await writeFile(path.join(directory, markerName), JSON.stringify({ version: 1, pid: process.pid }),
      { flag: 'wx', mode: 0o600, flush: true });
    const close = () => this.#discard(base, name, pid => pid === process.pid).catch(() => {});
    const payload = path.join(directory, 'payload');
    try {
      await mkdir(payload, { mode: 0o700 });
      return { directory: payload, close };
    } catch (error) {
      await close();
      throw error;
    }
  }

  async #discard(base, name, canRemove) {
    if (!workName.test(name) || path.relative(base, await this.#base())) return;
    const directory = path.join(base, name);
    const identity = await directoryIdentity(directory);
    const pid = await owner(directory);
    if (!pid || !canRemove(pid)) return;
    // Claim the checked directory before removing it. If another startup won
    // the claim, or a path changed, the operation leaves the entry alone.
    const claimed = path.join(base, `reap-${randomUUID()}`);
    await rename(directory, claimed);
    if (!sameEntry(await directoryIdentity(claimed), identity) || await owner(claimed) !== pid) return;
    const payload = path.join(claimed, 'payload');
    const exists = await directoryIdentity(payload).then(() => true, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    // Keep the ownership record until the payload is gone so startup can
    // resume an interrupted removal of a claimed directory.
    if (exists) await rm(payload, { recursive: true, force: true, maxRetries: 2 });
    await unlink(path.join(claimed, markerName));
    await rmdir(claimed);
  }
}
