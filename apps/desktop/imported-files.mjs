import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const interval = 1800;
const assetKey = ({ nodeId, schemeId }) => (schemeId ?? '') + ':' + nodeId;
const pathKey = file => process.platform === 'win32' ? file.toLowerCase() : file;
const isManaged = relative => /^(?:assets|\.forge|\.archive)(?:[\\/]|$)/i.test(relative);

function relativeTo(root, file) {
  const relative = path.relative(root, file);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) ? relative : null;
}

async function verifiedFile(file) {
  const [info, resolved] = await Promise.all([lstat(file, { bigint: true }), realpath(file)]);
  if (!info.isFile() || pathKey(resolved) !== pathKey(file)) return;
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

export class ImportedFiles {
  #root;
  #session;
  #drafts = new Map();
  #request;
  #changed;
  #canRefresh;
  #preparePreview;
  #reportRefresh;

  constructor(profile, request, changed, canRefresh, preparePreview, reportRefresh) {
    this.#root = path.join(profile, 'imported-file-sources');
    this.#request = request;
    this.#changed = changed;
    this.#canRefresh = canRefresh;
    this.#preparePreview = preparePreview;
    this.#reportRefresh = reportRefresh;
  }

  stop() {
    clearTimeout(this.#session?.timer);
    this.#session = undefined;
  }

  start(projectId, directory, temporary) {
    if (this.#session?.projectId === projectId && this.#session.directory === directory) return;
    this.stop();
    const location = path.join(this.#root, projectId + '.json');
    const draft = this.#drafts.get(projectId);
    const session = { projectId, directory, temporary, location, accepted: new Map(), writing: Promise.resolve() };
    this.#session = session;
    session.ready = Promise.all([
      realpath(directory),
      draft ?? (temporary ? new Map() : readFile(location, 'utf8').then(text => {
        const entries = JSON.parse(text);
        return new Map(Object.entries(entries));
      }).catch(() => new Map())),
    ]).then(([root, sources]) => {
      session.root = root;
      session.sources = sources;
      if (temporary) this.#drafts.set(projectId, sources);
      else if (draft) {
        this.#drafts.delete(projectId);
        return this.#save(session);
      }
    });
    void session.ready.catch(() => {});
    this.#schedule(session, 400);
  }

  async record(paths, items, schemeId) {
    const session = this.#session;
    if (!session) return;
    await session.ready;
    let changed = false;
    for (const [index, item] of items.entries()) {
      if (!item.asset || !item.nodeId) continue;
      const input = paths[index];
      const file = await realpath(path.dirname(input)).then(parent => path.join(parent, path.basename(input))).catch(() => null);
      if (!file) continue;
      const relative = relativeTo(session.root, file);
      if (relative && isManaged(relative)) continue;
      session.sources.set(assetKey({ nodeId: item.nodeId, schemeId }), {
        assetId: item.asset.assetId, file: relative ?? file, relative: Boolean(relative),
      });
      changed = true;
    }
    if (changed) await this.#save(session);
  }

  async forget(nodeId) {
    const session = this.#session;
    if (!session) return;
    await session.ready;
    if (session.sources.delete(assetKey({ nodeId }))) await this.#save(session);
  }

  #save(session) {
    if (session.temporary) return;
    const content = JSON.stringify(Object.fromEntries(session.sources));
    session.writing = session.writing.catch(() => {}).then(async () => {
      await mkdir(this.#root, { recursive: true });
      const temporary = session.location + '-' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, content, { flag: 'wx' });
        await rename(temporary, session.location);
      } finally {
        await unlink(temporary).catch(() => {});
      }
    });
    return session.writing;
  }

  #schedule(session, delay = interval) {
    if (this.#session !== session) return;
    session.timer = setTimeout(() => {
      void this.#refresh(session).catch(() => {}).finally(() => this.#schedule(session));
    }, delay).unref();
  }

  async #refresh(session) {
    const isCurrent = () => this.#session === session && this.#canRefresh();
    if (!isCurrent()) return;
    await session.ready;
    if (!isCurrent()) return;
    const input = { projectId: session.projectId };
    const catalog = await this.#request(input, { kind: 'importedAssetSources', knownRevision: session.catalog?.[0] });
    if (!catalog.ok || !isCurrent()) return;
    session.catalog = catalog.value ?? session.catalog;
    if (!session.catalog) return;
    let [revision, cards] = session.catalog;
    const groups = new Map();
    for (const card of cards) {
      const known = session.sources.get(assetKey(card));
      const source = known?.assetId === card.assetId ? known : undefined;
      const relative = source?.relative ? source.file : source ? null : card.relativePath;
      const file = relative ? path.resolve(session.root, relative) : source?.file;
      if (!file || !path.isAbsolute(file) ||
        (relative && (!relativeTo(session.root, file) || isManaged(relative)))) continue;
      const key = pathKey(file);
      if (!groups.has(key)) groups.set(key, { file, cards: [] });
      groups.get(key).cards.push(card);
    }
    for (const key of session.accepted.keys()) if (!groups.has(key)) session.accepted.delete(key);
    const changedNodes = session.changedNodes ??= new Set();
    const started = performance.now();
    let completed = 0;
    let failed = 0;
    let bindingsChanged = false;
    for (const [key, group] of groups) {
      if (!isCurrent()) break;
      const fingerprint = await verifiedFile(group.file).catch(() => undefined);
      if (!fingerprint) {
        session.accepted.delete(key);
        continue;
      }
      const versionKey = (stat, entries) => stat + '|' + entries.map(card => card.sha256).sort().join(':');
      const signature = versionKey(fingerprint, group.cards);
      if (session.accepted.get(key) === signature) continue;
      if (!isCurrent()) break;
      const targets = group.cards.map(({ nodeId, schemeId, versionId }) => ({ nodeId, schemeId, versionId }));
      const reply = await this.#request(input, {
        kind: 'refreshImportedAssets', request: { source: group.file, targets, baseRevision: revision },
      });
      if (!reply.ok) {
        if (['REVISION_CONFLICT', 'CORE_BUSY', 'PROJECT_BUSY', 'PROJECT_CHANGED', 'SOURCE_CHANGED'].includes(reply.error.code)) break;
        session.accepted.set(key, signature);
        failed++;
        continue;
      }
      if (!reply.value) {
        session.accepted.set(key, signature);
        continue;
      }
      revision++;
      completed++;
      const { assetId, sha256 } = reply.value;
      if (this.#session === session) {
        await this.#preparePreview(session.directory, group.file, reply.value).catch(() => {});
      }
      for (const card of group.cards) {
        if (card.sha256 === sha256) continue;
        changedNodes.add(card.schemeId ?? card.nodeId);
        card.sha256 = sha256;
        const binding = session.sources.get(assetKey(card));
        if (binding?.assetId === card.assetId && binding.assetId !== assetId) {
          binding.assetId = assetId;
          bindingsChanged = true;
        }
      }
      session.accepted.set(key, versionKey(fingerprint, group.cards));
    }
    if (bindingsChanged) await this.#save(session).catch(() => {});
    if (completed || failed) {
      this.#reportRefresh({ projectId: session.projectId, revision, completed, failed, duration: performance.now() - started });
    }
    if (changedNodes.size && this.#session === session) {
      const view = await this.#request(input, { kind: 'view' });
      if (view.ok && this.#session === session) {
        this.#changed(session.projectId, view.value, changedNodes);
        changedNodes.clear();
      }
    }
  }
}
