import { visibleSpace } from './space-visibility.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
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

function graphBounds(boxes) {
  if (!boxes.length) return undefined;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const box of boxes) {
    left = Math.min(left, box.x);
    top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function graphPreview(source, before) {
  const space = visibleSpace(source);
  const measured = new Map(before?.nodes.filter(node => node.measured).map(node => [node.id, node]) ?? []);
  const nodes = space.nodes.map(node => {
    const type = node.content.typeId;
    const arrow = type === 'forge.space.arrow' && JSON.parse(node.content.payload);
    const stored = measured.get(node.id);
    const fallback = node.size ?? (type === 'forge.indicator' ? { width: 84, height: 66 }
      : /^forge\.signal-(button|schedule|timer|delay)$/.test(type ?? '') ? { width: 232, height: 232 }
      : arrow ? { width: 160, height: 64 } : { width: 232, height: 116 });
    return { id: node.id, ...node.position, ...fallback, color: node.color, arrow: arrow || undefined,
      ...(stored?.x === node.position.x && stored.y === node.position.y && stored.baseWidth === fallback.width &&
        stored.baseHeight === fallback.height && { width: stored.width, height: stored.height, measured: true }),
      baseWidth: fallback.width, baseHeight: fallback.height };
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const groups = (space.groups ?? []).flatMap(group => {
    const frame = group.frame;
    const extents = frame ? { ...frame.position, ...frame.size }
      : graphBounds(group.members.map(id => byId.get(id)).filter(Boolean));
    if (!extents) return [];
    const bounds = frame ? extents : { x: extents.x - 16, y: extents.y - 16, width: extents.width + 32, height: extents.height + 32 };
    return [{ id: group.id, color: group.color, ...bounds }];
  });
  const links = (space.links ?? []).filter(link => byId.has(link.source.nodeId) && byId.has(link.target.nodeId))
    .map(link => [link.source.nodeId, link.target.nodeId]);
  return { version: 3, nodes, groups, links };
}

async function projectFiles(directory) {
  const file = await stat(path.join(directory, '.forge', 'workspace.sqlite')).catch(() => null);
  const wal = file && await stat(path.join(directory, '.forge', 'workspace.sqlite-wal')).catch(() => null);
  return { file, revisedAt: (wal && wal.mtime > file.mtime ? wal : file)?.mtime.toISOString() };
}

async function readSavedGraph(entry) {
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(path.join(entry.directory, '.forge', 'workspace.sqlite'), { readOnly: true });
  try {
    const head = database.prepare('SELECT snapshot, digest FROM revisions JOIN head USING(revision) WHERE id=1 AND length(snapshot)<=33554432').get();
    if (!head || createHash('sha256').update(head.snapshot).digest('hex') !== head.digest) return entry.graph;
    const space = JSON.parse(Buffer.from(head.snapshot).toString('utf8'));
    return space.projectId === entry.id ? graphPreview(space, entry.graph) : entry.graph;
  } finally { database.close(); }
}

export class RecentProjects {
  #file;
  #writes = Promise.resolve();
  #legacyGraphs = new Map();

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

  async list(withPreview = false) {
    await this.#writes;
    const entries = await this.#read();
    const available = await Promise.all(entries.map(inspectRecentProject));
    const result = [];
    for (const [index, entry] of entries.entries()) {
      if (!available[index]) continue;
      const { id, title, openedAt, createdAt } = entry;
      let { revisedAt } = entry;
      let graph;
      if (withPreview) {
        graph = entry.graph;
        const stamp = (await projectFiles(entry.directory)).revisedAt;
        if (graph?.version !== 3 || stamp !== revisedAt) {
          const key = id + ':' + available[index] + ':' + (stamp ?? openedAt);
          graph = this.#legacyGraphs.get(key);
          if (!graph) {
            await setImmediate();
            graph = await readSavedGraph(entry).catch(() => entry.graph);
            if (graph?.version === 3) {
              if (this.#legacyGraphs.size >= maxEntries) this.#legacyGraphs.delete(this.#legacyGraphs.keys().next().value);
              this.#legacyGraphs.set(key, graph);
            }
          }
          revisedAt = stamp ?? revisedAt;
        }
      }
      result.push({ id, title, openedAt, createdAt, revisedAt, graph });
    }
    return result;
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
    const { file, revisedAt } = await projectFiles(directory);
    const entry = { id: space.projectId, title: space.title, directory, openedAt: new Date().toISOString(),
      createdAt: file?.birthtime.toISOString(), revisedAt,
    };
    if (!valid(entry)) return Promise.reject(new Error('Invalid recent project entry'));
    return this.#update(current => {
      const previous = current.find(item => item.id === entry.id && item.directory === directory);
      entry.graph = graphPreview(space, previous?.graph);
      return [entry, ...current.filter(item => item.id !== entry.id && item.directory !== directory)];
    });
  }

  async measure(id, directory, boxes) {
    const measured = new Map(boxes.map(box => [box.id, box]));
    return this.#update(current => {
      const item = current.find(entry => entry.id === id && entry.directory === directory);
      if (item?.graph?.version !== 3) return current;
      let changed = false;
      const nodes = item.graph.nodes.map(node => {
        const box = measured.get(node.id);
        if (!box || box.x !== node.x || box.y !== node.y ||
          node.width === box.width && node.height === box.height) return node;
        changed = true;
        return { ...node, width: box.width, height: box.height, measured: true };
      });
      if (!changed) return current;
      return current.map(entry => entry === item ? { ...entry, graph: { ...entry.graph, nodes } } : entry);
    });
  }

  #update(change) {
    const write = this.#writes.then(async () => {
      const current = await this.#read();
      const updated = change(current);
      if (updated === current) return;
      const projects = updated.slice(0, maxEntries);
      for (let index = projects.length - 1; index >= 0 && Buffer.byteLength(JSON.stringify({ version: 1, projects })) > maxBytes; index--) {
        projects[index] = { ...projects[index], graph: undefined };
      }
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
