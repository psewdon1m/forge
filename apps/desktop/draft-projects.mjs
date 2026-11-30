import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const draftName = /^Untitled(?:[1-9][0-9]*)?$/;
const projectId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const sessionName = /^([1-9]\d*)-([0-9a-f-]{36})$/;
const removal = { recursive: true, force: true, maxRetries: 4, retryDelay: 100 };

async function directories(directory) {
  try { return await readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

async function directChild(parent, child) {
  try {
    const info = await lstat(child);
    if (!info.isDirectory() || info.isSymbolicLink()) return null;
    const target = await realpath(child);
    return path.relative(parent, target) === path.basename(child) ? target : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export class DraftProjects {
  constructor(profile) {
    this.profile = profile;
    this.legacy = path.join(profile, 'Draft Projects');
    const resolved = path.resolve(profile);
    const namespace = createHash('sha256').update(process.platform === 'win32' ? resolved.toLowerCase() : resolved)
      .digest('hex').slice(0, 24);
    this.root = path.join(tmpdir(), 'forge-drafts-' + namespace);
    this.directory = path.join(this.root, process.pid + '-' + randomUUID());
  }

  contains(directory) {
    if (!directory) return false;
    return draftName.test(path.relative(this.directory, directory)) || this.containsLegacy(directory);
  }

  containsLegacy(directory) {
    return Boolean(directory && draftName.test(path.relative(this.legacy, directory)));
  }

  async #root() {
    return directChild(await realpath(path.dirname(this.root)), this.root);
  }

  async sweep() {
    const legacy = await directChild(await realpath(this.profile), this.legacy);
    if (legacy) await rmdir(legacy).catch(() => {});
    const root = await this.#root();
    if (!root) return;
    for (const entry of await directories(root)) {
      const match = sessionName.exec(entry.name);
      if (!entry.isDirectory() || !match || !projectId.test(match[2])) continue;
      const pid = Number(match[1]);
      if (!Number.isSafeInteger(pid) || pid > 0x7fffffff) continue;
      try { process.kill(pid, 0); continue; }
      catch (error) { if (error.code !== 'ESRCH') continue; }
      const target = await directChild(root, path.join(root, entry.name));
      if (target) await rm(target, removal).catch(() => {});
    }
    await rmdir(root).catch(() => {});
  }

  async close() {
    const root = await this.#root();
    if (!root) return;
    const session = await directChild(root, this.directory);
    if (session) await rm(session, removal);
    await rmdir(root).catch(() => {});
  }

  async #prepare() {
    await mkdir(this.root, { recursive: true });
    const root = await this.#root();
    if (!root) throw new Error('The temporary project folder is unavailable');
    await mkdir(path.join(root, path.basename(this.directory)), { recursive: true });
    const session = await directChild(root, this.directory);
    if (!session) throw new Error('The working folder is unavailable');
    return session;
  }

  async nextTitle(occupied) {
    const session = await this.#prepare();
    const used = new Set([...(await directories(session)), ...(await directories(this.legacy))]
      .map(entry => entry.name.toLowerCase()).concat(occupied.map(name => name.toLowerCase())));
    let title = 'Untitled';
    for (let index = 1; used.has(title.toLowerCase()); index++) title = 'Untitled' + index;
    return title;
  }

  async entries() {
    const roots = await directories(this.legacy);
    return (await Promise.all(roots.filter(entry => entry.isDirectory() && draftName.test(entry.name)).map(async entry => {
      const directory = path.join(this.legacy, entry.name);
      try {
        const manifest = await this.manifest(directory);
        return manifest && { id: manifest.id, title: entry.name, directory, openedAt: manifest.updatedAt };
      } catch { return null; }
    }))).filter(Boolean).sort((left, right) => right.openedAt.localeCompare(left.openedAt));
  }

  async manifest(directory) {
    if (!this.contains(directory)) return null;
    const root = draftName.test(path.relative(this.directory, directory))
      ? await this.#session() : await directChild(await realpath(this.profile), this.legacy);
    if (!root) return null;
    const target = await directChild(root, directory);
    if (!target) return null;
    const file = path.join(target, '.forge', 'project.json');
    const [metadata, stats] = await Promise.all([lstat(path.dirname(file)), lstat(file)]);
    if (!metadata.isDirectory() || metadata.isSymbolicLink() || !stats.isFile() || stats.isSymbolicLink() || stats.size > 4096) return null;
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    if (manifest.format !== 'forge-project' || !projectId.test(manifest.projectId)) return null;
    return { id: manifest.projectId, target, updatedAt: stats.mtime.toISOString() };
  }

  async discard(directory, id, published = false) {
    const manifest = await this.manifest(directory);
    if (manifest?.id !== id) throw new Error('Draft folder no longer matches the original project');
    await rm(manifest.target, removal);
    for (const kind of published ? ['.staging'] : ['.staging', '.edits']) {
      const stage = await this.#stage(id, kind, false);
      if (stage) await rm(stage, removal);
    }
  }

  async #session() {
    const root = await this.#root();
    return root && directChild(root, this.directory);
  }

  async #stage(id, kind, create) {
    if (!projectId.test(id)) return null;
    const session = create ? await this.#prepare() : await this.#session();
    if (!session) return null;
    const parent = path.join(session, kind);
    if (create) await mkdir(parent, { recursive: true });
    const staging = await directChild(session, parent);
    if (!staging) return null;
    const child = path.join(staging, id);
    if (create) await mkdir(child, { recursive: true });
    return directChild(staging, child);
  }

  async staging(id, edit = false) {
    const stage = await this.#stage(id, edit ? '.edits' : '.staging', true);
    if (!stage) throw new Error('The temporary project staging folder is unavailable');
    return stage;
  }

  async includesParent(parent) {
    const target = await realpath(parent);
    const roots = [await this.#root(), await directChild(await realpath(this.profile), this.legacy)];
    return roots.some(root => {
      if (!root) return false;
      const relative = path.relative(root, target);
      return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
    });
  }
}
