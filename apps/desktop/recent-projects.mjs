import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

const maxEntries = 20;
const maxBytes = 640 * 1024;
const projectId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function valid(entry) {
  return entry && typeof entry.id === 'string' && projectId.test(entry.id)
    && typeof entry.title === 'string' && entry.title.length <= 480
    && typeof entry.directory === 'string' && entry.directory.length < 32768 && path.isAbsolute(entry.directory)
    && typeof entry.openedAt === 'string' && Number.isFinite(Date.parse(entry.openedAt));
}

export async function inspectRecentProject(entry) {
  const metadata = path.join(entry.directory, '.forge');
  try {
    const [root, forge] = await Promise.all([lstat(entry.directory, { bigint: true }), lstat(metadata)]);
    if (!root.isDirectory() || !forge.isDirectory()) return undefined;
    const manifestPath = path.join(metadata, 'project.json');
    const databasePath = path.join(metadata, 'workspace.sqlite');
    const [manifestInfo, databaseInfo] = await Promise.all([lstat(manifestPath), lstat(databasePath)]);
    if (!manifestInfo.isFile() || manifestInfo.size > 4096 || !databaseInfo.isFile() || databaseInfo.size < 100) return undefined;
    const manifest = await open(manifestPath, 'r');
    try {
      const bytes = Buffer.alloc(4097);
      const { bytesRead } = await manifest.read(bytes);
      if (bytesRead > 4096) return undefined;
      const value = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
      if (value?.format !== 'forge-project' || value.projectId !== entry.id || value.schemaVersion !== 1) return undefined;
    } finally { await manifest.close(); }
    const database = await open(databasePath, 'r');
    try {
      const header = Buffer.alloc(100);
      const { bytesRead } = await database.read(header);
      if (bytesRead !== 100 || header.toString('latin1', 0, 16) !== 'SQLite format 3\0' ||
        header.readUInt32BE(60) !== 1 || header.readUInt32BE(68) !== 0x464f5247) return undefined;
    } finally { await database.close(); }
    return `${root.dev}:${root.ino}:${root.birthtimeNs}`;
  } catch { return undefined; }
}

export class RecentProjects {
  #file;
  #writes = Promise.resolve();

  constructor(directory) {
    this.#file = path.join(directory, 'recent-projects.json');
  }

  async #read() {
    let file;
    try {
      file = await open(this.#file, 'r');
      const bytes = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await file.read({ buffer: bytes });
      if (bytesRead > maxBytes) return [];
      const document = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
      if (document?.version !== 1 || !Array.isArray(document.projects)) return [];
      return document.projects.filter(valid).slice(0, maxEntries);
    } catch (error) {
      if (error instanceof SyntaxError || error.code === 'ENOENT') return [];
      throw error;
    } finally {
      await file?.close();
    }
  }

  async list() {
    await this.#writes;
    const entries = await this.#read();
    const available = await Promise.all(entries.map(inspectRecentProject));
    return entries.filter((_, index) => available[index]).map(({ id, title, openedAt, createdAt, revisedAt, graph }) =>
      ({ id, title, openedAt, createdAt, revisedAt, graph }));
  }

  async registeredIds() {
    await this.#writes;
    return (await this.#read()).map(entry => entry.id);
  }

  async otherDirectories(id) {
    await this.#writes;
    return (await this.#read()).filter(entry => entry.id !== id).map(entry => entry.directory);
  }

  async entry(id) {
    if (typeof id !== 'string' || !projectId.test(id)) return undefined;
    await this.#writes;
    return (await this.#read()).find(entry => entry.id === id);
  }

  async forget({ id, directory }) {
    await this.#update(current => current.filter(item => item.id !== id || item.directory !== directory));
  }

  async record(space, directory) {
    const file = await stat(path.join(directory, '.forge', 'workspace.sqlite')).catch(() => null);
    const revisions = file && await stat(path.join(directory, '.forge', 'workspace.sqlite-wal')).catch(() => null);
    const nodes = space.nodes.slice(0, 600).map(node => ({
      id: node.id, x: node.position.x, y: node.position.y, width: node.size?.width ?? 232, height: node.size?.height ?? 116,
    }));
    const ids = new Set(nodes.map(node => node.id));
    const links = (space.links ?? []).filter(link => ids.has(link.source.nodeId) && ids.has(link.target.nodeId))
      .slice(0, 1200).map(link => [link.source.nodeId, link.target.nodeId]);
    const entry = { id: space.projectId, title: space.title, directory, openedAt: new Date().toISOString(),
      createdAt: file?.birthtime.toISOString(), revisedAt: (revisions && revisions.mtime > file.mtime ? revisions : file)?.mtime.toISOString(),
      graph: { nodes, links },
    };
    if (!valid(entry)) return Promise.reject(new Error('Invalid recent project entry'));
    return this.#update(current => [entry, ...current.filter(item => item.id !== entry.id && item.directory !== directory)]);
  }

  #update(change) {
    const write = this.#writes.then(async () => {
      const projects = change(await this.#read()).slice(0, maxEntries);
      while (Buffer.byteLength(JSON.stringify({ version: 1, projects })) > maxBytes) projects.pop();
      await mkdir(path.dirname(this.#file), { recursive: true });
      const temporary = this.#file + '.' + randomUUID() + '.tmp';
      const file = await open(temporary, 'wx', 0o600);
      try {
        try {
          await file.writeFile(JSON.stringify({ version: 1, projects }));
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(temporary, this.#file);
      } finally {
        await unlink(temporary).catch(() => {});
      }
    });
    this.#writes = write.catch(() => {});
    return write;
  }
}
