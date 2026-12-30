import { createReadStream } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { lstat, readFile, writeFile, link, unlink, statfs, copyFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import http from 'node:http';
import path from 'node:path';
import { hash, decode, checkedDirectory } from './ai-store.mjs';
import { sense } from './ai-runtime.mjs';

const maxWeb = 24 * 1024 * 1024;
const extension = (s) => (/^\.[a-z0-9]{1,12}$/i.test(path.extname(s)) ? path.extname(s).toLowerCase() : '.bin');
const local = 'Local Only';
export const policies = [local, 'Ask Before Sending', 'Cloud Allowed'];
export const strictest = (entries) => policies[Math.min(2, ...entries.map((x) => Math.max(0, policies.indexOf(x))))];
export const inputs = (view, node) =>
  (view.resolvedLinks ?? view.space.links ?? []).filter(
    (l) => l.target.nodeId === node && !['ExportPath', 'Signal'].includes(l.dataType)
  );
const body = (n) => decode(n.content.payload);
const gap = (address, text) => ({ address, text, data: { gap: true } });
export async function checkSpace(dir, needed = 0, reserve = 128) {
  const stats = await statfs(dir);
  if (stats.bavail * stats.bsize < needed + reserve * 1048576) throw Error('Low disk space. Free space and retry.');
}
async function digest(file) {
  const h = createHash('sha256');
  for await (const buf of createReadStream(file)) h.update(buf);
  return h.digest('hex');
}
function safeUrl(value) {
  const u = new URL(value);
  if (
    !['https:', 'http:'].includes(u.protocol) ||
    u.port ||
    u.username ||
    u.password ||
    u.hostname.endsWith('.local') ||
    u.href.length > 8192
  )
    throw Error('Only public web pages on standard ports are supported.');
  u.hash = '';
  return u;
}
async function web(value, signal, redirects = 0) {
  const u = safeUrl(value);
  if (redirects > 4) throw Error('Too many redirects.');
  const { address } = await lookup(u.hostname, { family: 4 });
  const [a, b, c] = address.split('.').map(Number);
  if (
    [0, 10, 127].includes(a) ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b < 128) ||
    (a === 192 && (b === 168 || b === 0 || b === 88)) ||
    (a === 198 && [18, 19, 51].includes(b)) ||
    (a === 203 && b === 0 && c === 113)
  )
    throw Error('Private network requests are disabled.');
  const res = await new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).get(
      u,
      {
        agent: false,
        family: 4,
        signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
        lookup: (_, __, cb) => cb(null, address, 4),
        headers: { 'user-agent': 'Forge Research/1.0', 'accept-encoding': 'identity' },
      },
      resolve
    );
    req.on('error', reject);
  });
  if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
    res.destroy();
    const next = safeUrl(new URL(res.headers.location, u));
    if (u.protocol === 'https:' && next.protocol !== 'https:') throw Error('Insecure redirect.');
    return web(next, signal, redirects + 1);
  }
  if (res.statusCode !== 200) {
    res.destroy();
    throw Error('HTTP ' + res.statusCode);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > maxWeb) throw Error('Page exceeds 24 MiB. Import a local copy.');
    chunks.push(chunk);
  }
  const type = res.headers['content-type']?.split(';')[0] ?? '';
  return { bytes: Buffer.concat(chunks), url: u.href, type, modified: res.headers['last-modified'] };
}
export async function page(value, signal) {
  const u = safeUrl(value);
  const youtube = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(u.hostname);
  const r = await web(
    youtube ? 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(u.href) : value,
    signal
  );
  const text = r.bytes.toString('utf8');
  if (youtube) {
    const info = decode(text);
    if (!info.title) throw Error('YouTube metadata is unavailable.');
    return {
      url: u.href,
      blocks: [{ address: 'YouTube · metadata only', text: info.title + ' · ' + info.author_name }],
      warnings: ['No speech, frames or audio. Attach an authorized transcript or video copy.'],
    };
  }
  if (!/^text\/|application\/(json|xml)/.test(r.type)) return r;
  const html = text
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(p|h[1-6]|div|li|tr|article|section)>|<br\b[^>]*>/gi, '\n')
    .replace(/<[^>]{1,6000}>/g, ' ')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"');
  const blocks = (/html/.test(r.type) ? html : text)
    .split('\n')
    .map((t) => t.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 15000)
    .map((text, i) => ({ address: '§ ' + (i + 1), text }));
  return {
    url: r.url,
    modified: r.modified,
    blocks,
    warnings: blocks.length ? [] : ['No static text. Supply a saved page.'],
  };
}
function linksOf(view, node, seen = new Set()) {
  if (seen.has(node.id)) return [];
  seen.add(node.id);
  const data = body(node);
  const own =
    node.content.typeId === 'forge.site'
      ? [data.reference ?? { url: data.url }]
      : node.content.typeId === 'forge.sources'
        ? (data.links ?? [])
        : [];
  return [
    ...own,
    ...inputs(view, node.id)
      .filter((l) => l.dataType === 'LinkCollection' || l.source.portId === 'url')
      .flatMap((l) => {
        const src = view.space.nodes.find((s) => s.id === l.source.nodeId);
        return src ? linksOf(view, src, seen) : [];
      }),
  ].filter((x) => x?.url);
}
export function structured(kind, data) {
  if (data.sheets)
    return data.sheets.flatMap((sheet) =>
      sheet.rows.map((row, i) => ({
        address: sheet.name + ' · row ' + (i + 1),
        text: row.cells.map((c, k) => (sheet.columns[k]?.name ?? k) + ' = ' + c).join(' | '),
        data: { row: row.id, cells: row.cells },
      }))
    );
  if (kind === 'GraphData') {
    const elements = data.elements ?? data.nodes ?? data.objects ?? [];
    return [
      ...elements.map((x) => ({ address: 'Element ' + x.id, text: JSON.stringify(x) })),
      ...(data.edges ?? data.links ?? data.lines ?? []).map((x) => ({
        address: 'Edge ' + x.id,
        text: JSON.stringify(x),
        data: {
          relations: [
            {
              from: x.source?.nodeId ?? x.from?.id ?? x.from ?? x.source,
              to: x.target?.nodeId ?? x.to?.id ?? x.to ?? x.target,
              label: x.label ?? x.text,
            },
          ],
        },
      })),
    ];
  }
  const permitted = [
    'items',
    'entries',
    'records',
    'rows',
    'columns',
    'colors',
    'swatches',
    'marks',
    'tasks',
    'title',
    'text',
    'description',
    'links',
    'groups',
    'palette',
    'values',
  ];
  return Object.entries(data)
    .filter(([k]) => permitted.includes(k))
    .flatMap(([key, v]) =>
      (Array.isArray(v) ? v : [v]).map((x, i) => ({
        address: key + ' ' + (i + 1),
        text: typeof x === 'string' ? x : JSON.stringify(x),
      }))
    );
}

export function mediaTiming(store, refs) {
  const durations = [],
    subtitles = [];
  for (const ref of refs) {
    for (const row of store.all(
      "SELECT address,data FROM fragments WHERE artifact=? AND (address='Video' OR address LIKE 'Transcript%')",
      ref.id
    )) {
      const data = decode(row.data);
      if (data.frames && data.fps) durations.push(data.frames / data.fps);
      if (data.interval) {
        const times = data.interval.match(/(?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3}/g);
        if (times?.length === 2)
          subtitles.push(
            times.map((t) =>
              t
                .replace(',', '.')
                .split(':')
                .reduce((s, v) => s * 60 + Number(v), 0)
            )
          );
      }
    }
  }
  if (!durations.length) return 'No video copy · frames unavailable';
  const end = Math.min(...durations);
  const mismatch = Math.max(...durations) - end > 0.5 || subtitles.some(([a, b]) => a > b || b > end + 0.5);
  return mismatch
    ? 'Timecode mismatch · treat copies as separate edits'
    : end.toFixed(2) + ' s · ' + subtitles.length + ' subtitle cues in range · original edit unverified';
}
export class Acquisition {
  constructor(store, worker) {
    this.store = store;
    this.worker = worker;
  }
  path(name) {
    if (!/^[a-f\d]{64}\.[a-z0-9]{1,12}$/.test(name)) throw Error('Invalid object reference.');
    return path.join(checkedDirectory(this.store.root, 'objects'), name);
  }
  async original(name, verify = true) {
    const file = this.path(name);
    const info = await lstat(file);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.nlink !== 1 ||
      (verify && (await digest(file)) !== name.slice(0, 64))
    )
      throw Error('Source integrity error.');
    return file;
  }
  async keep(title, load, expected) {
    const ext = extension(title);
    if (expected && /^[a-f\d]{64}$/.test(expected)) {
      try {
        await this.original(expected + ext);
        return expected + ext;
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    const tmp = path.join(checkedDirectory(this.store.root, 'cache'), randomUUID() + ext);
    try {
      await load(tmp);
      const key = await digest(tmp);
      if (expected && key !== expected) throw Error('Source version changed during capture.');
      const name = key + ext;
      try {
        await link(tmp, this.path(name));
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      return name;
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
  async add(owner, { kind, value, title, policy = local }) {
    const id = randomUUID();
    if (kind === 'file') {
      const info = await lstat(value);
      if (!info.isFile() || info.isSymbolicLink() || value.split(/[\\/]/).includes('.forge'))
        throw Error('Choose a regular file outside Forge storage.');
      await checkSpace(this.store.root, info.size);
      title = path.basename(value);
      value = await this.keep(title, (dest) => copyFile(value, dest, 1));
    } else {
      if (!['text', 'url'].includes(kind) || typeof value !== 'string' || !value.trim() || value.length > 2000000)
        throw Error('Enter a URL or text.');
      if (kind === 'url') value = safeUrl(value).href;
      title = title || value.slice(0, 100);
    }
    this.store.run(
      'INSERT INTO sources VALUES(?,?,?,?,?,?,1,?)',
      id,
      owner,
      String(title).slice(0, 300),
      kind,
      value,
      policies.includes(policy) ? policy : local,
      Date.now()
    );
    return id;
  }
  async list(view, node, request, signal) {
    const s = this.store;
    const dev = node.content.typeId === 'forge.development';
    const all = dev
      ? s
          .all('SELECT * FROM sources WHERE owner=? AND enabled=1', node.id)
          .map((row) => ({ ...row, ...s.config('derived:' + row.id) }))
      : [];
    for (const link of inputs(view, node.id)) {
      signal.throwIfAborted();
      const source = view.space.nodes.find((n) => n.id === link.source.nodeId);
      if (!source) continue;
      const type = link.dataType;
      const origin = source.label || source.id;
      const base = {
        id: link.id,
        title: origin,
        policy: s.config('policy:' + link.id).value ?? local,
        origin,
        via: source.id,
        port: link.source.portId,
        type,
      };
      const cmd = { targetId: node.id, linkId: link.id };
      if (source.content.typeId === 'forge.development') {
        const m = s.active(source.id);
        all.push({ ...base, kind: 'collection', rev: m.rev, refs: m.items, gaps: m.gaps });
      } else if (type === 'EvidenceData') {
        const published = s.published(source.id, base.port);
        if (published)
          all.push({
            ...base,
            kind: 'blocks',
            policy: strictest([base.policy, published.policy]),
            blocks: published.blocks,
            lineage: published.lineage,
            roots: published.roots,
            version: published.version,
            generated: true,
          });
        else all.push({ ...base, kind: 'missing', reason: 'No published result' });
      } else if (['FileCollection', 'ImageCollection', 'TableSource'].includes(type)) {
        let offset = 0,
          sourceRevision;
        do {
          const page = await request({ kind: 'linkedAssets', ...cmd, sourceRevision, offset, limit: 100 });
          sourceRevision = page.sourceRevision;
          for (const f of page.items) {
            const id = link.id + '/' + f.assetId;
            all.push({
              ...base,
              id,
              kind: 'linked',
              title: f.name,
              sha: f.sha256,
              bytes: f.bytes,
              version: f.versionId,
              load: (destination) =>
                request({
                  kind: 'exportLinkedWorkflowFile',
                  ...cmd,
                  sourceRevision,
                  versionId: f.versionId,
                  destination,
                }),
            });
          }
          if (!offset && page.unavailableCount)
            all.push({ ...base, kind: 'missing', reason: page.unavailableCount + ' files unavailable' });
          offset = page.nextOffset;
        } while (offset != null);
      } else if (
        type === 'LinkCollection' ||
        (source.content.typeId === 'forge.site' && link.source.portId === 'url')
      ) {
        for (const item of linksOf(view, source))
          all.push({
            ...base,
            kind: dev ? 'url' : 'text',
            id: link.id + '/' + hash(item.url),
            title: item.title ?? item.url,
            value: item.url,
          });
      } else if (type === 'TextContent') {
        const data = source.content.kind === 'note' ? source.content : await request({ kind: 'linkedText', ...cmd });
        all.push({ ...base, kind: 'text', value: data.text });
      } else {
        const data =
          type === 'TabularData' ? (await request({ kind: 'linkedDataset', ...cmd })).workbook : body(source);
        const blocks = structured(type, data);
        all.push({ ...base, kind: blocks.length ? 'blocks' : 'missing', blocks, reason: 'Needs adapter for ' + type });
      }
    }
    const accepted = all.filter((x) => s.allowed({ source: x.id, lineage: x.lineage }));
    for (const x of accepted) {
      const companions = accepted.filter((f) => f.sidecarFor === x.id);
      if (!companions.length) continue;
      x.companions = companions.map((f) => ({ title: f.title, value: f.value }));
      x.lineage = [...(x.lineage ?? []), ...companions.map((f) => f.id)];
      x.policy = strictest([x.policy, ...companions.map((f) => f.policy)]);
    }
    return accepted.filter((x) => !x.sidecarFor);
  }
  // Only granted, explicitly attached files can satisfy a glTF resource URI.
  async bundleGltf(name, companions, signal) {
    const file = await this.original(name);
    if ((await lstat(file)).size > 32 * 1048576) throw Error('Use a GLB for large manifests.');
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    let total = 0;
    for (const item of [...(manifest.buffers ?? []), ...(manifest.images ?? [])]) {
      signal.throwIfAborted();
      if (!item.uri || item.uri.startsWith('data:')) continue;
      const matches = companions.filter((f) => f.title === decodeURIComponent(item.uri));
      if (!matches.length) continue;
      if (matches.length > 1) throw Error('Remove duplicate companion files.');
      const input = await this.original(matches[0].value);
      total += (await lstat(input)).size;
      if (total > 64 * 1048576) throw Error('Use GLB for companions over 64 MiB.');
      const mime =
        { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extension(input)] ??
        'application/octet-stream';
      item.uri = 'data:' + mime + ';base64,' + (await readFile(input)).toString('base64');
    }
    await checkSpace(this.store.root, total * 2);
    return this.keep('bundle.gltf', (dest) => writeFile(dest, JSON.stringify(manifest), { flag: 'wx' }));
  }
  async decodeFile(name, options, signal) {
    const file = await this.original(name);
    if (/\.(step|stp|iges|igs|brep)$/i.test(name)) {
      return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./ai-cad.cjs', import.meta.url), {
          workerData: { file, deep: options.depth === 'Deep' },
        });
        const signalOrTimeout = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
        const stop = () => {
          void worker.terminate();
          reject(signalOrTimeout.reason);
        };
        signalOrTimeout.addEventListener('abort', stop, { once: true });
        worker.once('message', (r) => (r.error ? reject(Error(r.error)) : resolve(r)));
        worker.once('error', reject);
        worker.once('exit', (code) => {
          signalOrTimeout.removeEventListener('abort', stop);
          if (code) reject(Error('CAD worker stopped.'));
        });
      });
    }
    if (/\.(txt|log|md|json|jsonl|xml|svg|html|css|js|ts|py|rs|yaml|yml|rtf)$/i.test(name)) {
      if ((await lstat(file)).size > 24000000) throw Error('Text exceeds 24 MB.');
      const text = await readFile(file, 'utf8');
      const blocks = text
        .split(/\r?\n/)
        .slice(0, 25000)
        .map((line, i) => ({ address: 'Line ' + (i + 1), text: line }))
        .filter((x) => x.text.trim());
      return { blocks, warnings: blocks.length >= 25000 ? ['Line limit reached'] : [] };
    }
    let value;
    try {
      value = await this.worker.submit({ file, options }, signal);
    } catch (e) {
      signal.throwIfAborted();
      if (!e.message.includes('No offline decoder')) throw e;
      value = { blocks: [], warnings: [e.message] };
    }
    if (options.sense || !value.blocks.length) {
      try {
        const text = await sense(file, signal);
        if (text) value.blocks.push({ address: 'Omni Sense', text: text.slice(0, 24000) });
      } catch (e) {
        signal.throwIfAborted();
        if (!value.blocks.length || options.required) throw e;
        value.warnings.push(e.message);
      }
    }
    return value;
  }
  async one(x, options, signal, refresh) {
    const s = this.store;
    let name = x.kind === 'file' ? x.value : null;
    let result, webInfo;
    const key = hash([
      4,
      x.kind,
      x.value,
      x.version,
      x.companions,
      x.sha,
      x.kind === 'linked' ? extension(x.title) : null,
      x.blocks,
      x.reason,
      options,
      x.generated,
      x.lineage,
    ]);
    const saved = s.config('cache:' + key);
    if (saved.id && s.get('SELECT id FROM artifacts WHERE id=?', saved.id) && (!refresh || x.kind !== 'url'))
      return saved;
    if (x.kind === 'linked') {
      await checkSpace(s.root, x.bytes);
      name = await this.keep(x.title, x.load, x.sha);
    }
    if (x.kind === 'url') {
      const { blocks, bytes, warnings, url, type, modified } = await page(x.value, signal);
      webInfo = { url, modified, fetched: Date.now() };
      if (bytes) {
        const suffix = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' }[
          type
        ];
        if (!suffix) throw Error('Unsupported web media. Import an authorized file.');
        name = await this.keep('download' + suffix, (dest) => writeFile(dest, bytes, { flag: 'wx' }));
      } else result = { blocks, warnings };
    } else if (x.kind === 'blocks') result = { blocks: x.blocks, warnings: [] };
    else if (x.kind === 'missing') result = { blocks: [gap('Unavailable', x.reason)], warnings: [x.reason] };
    else if (x.kind === 'text') result = { blocks: [{ address: 'Text', text: x.value }], warnings: [] };
    if (name?.endsWith('.gltf') && x.companions) name = await this.bundleGltf(name, x.companions, signal);
    const digest = name?.slice(0, 64) ?? hash(result.blocks);
    const id = hash([digest, name && extension(name), options, x.generated, x.lineage, 4]);
    if (!s.get('SELECT 1 FROM artifacts WHERE id=?', id)) {
      if (name) {
        try {
          result = await this.decodeFile(name, options, signal);
        } catch (e) {
          signal.throwIfAborted();
          if (options.required) throw e;
          result = { blocks: [gap('Unavailable', e.message)], warnings: [e.message] };
        }
      }
      if (options.required && result.warnings.length) throw Error(result.warnings.join(' · '));
      signal.throwIfAborted();
      s.putArtifact(
        id,
        x.id,
        digest,
        { name, options, webInfo, created: Date.now(), warnings: result.warnings },
        result.blocks
      );
    }
    const ref = { id, digest, webInfo, warnings: s.artifact(id).warnings };
    s.set('cache:' + key, ref);
    return ref;
  }
  async build(view, node, request, signal, { event, refresh = false, progress = () => {} } = {}) {
    const s = this.store;
    const { depth = 'Standard', custom = {}, paused } = s.config(node.id);
    if (paused && !event) return;
    const options = { depth, ...(depth === 'Custom' ? custom : {}), ...(depth === 'Deep' ? { sense: true } : {}) };
    const reservation = event ? s.reserve(node.id, event, {}) : null;
    if (reservation?.repeated) {
      if (reservation.state !== 'ready') throw Error('Snapshot ' + reservation.state);
      return { repeated: true, ...s.latest(node.id, reservation.rev) };
    }
    let rev = reservation?.rev;
    try {
      const sources = await this.list(view, node, request, signal);
      if (!event && !s.latest(node.id) && (!sources.length || sources.every((x) => x.kind === 'collection' && !x.rev)))
        return;
      const signature = hash([4, sources, options]);
      if (!event && !refresh && signature === s.latest(node.id)?.signature) return;
      if (event && s.get('SELECT 1 FROM revisions WHERE node=? AND rev=? AND state=?', node.id, rev, 'building')) {
        s.run(
          'UPDATE revisions SET manifest=? WHERE node=? AND rev=?',
          JSON.stringify({
            options,
            sources: sources.map((x) => ({ source: x.id, version: x.version, title: x.title })),
          }),
          node.id,
          rev
        );
      }
      await checkSpace(s.root);
      rev ??= s.reserve(node.id, randomUUID(), {}).rev;
      const manifest = {
        items: [],
        gaps: [],
        options,
        sourceKeys: sources.map((x) => hash(x)),
        mode: event ? 'Snapshot' : 'Live',
        upstream: {},
      };
      const add = (ref) => {
        if (!s.allowed(ref)) return;
        const other = manifest.items.find((i) => i.id === ref.id);
        if (other) {
          other.paths.push(...ref.paths);
          other.policy = strictest([other.policy, ref.policy]);
          other.lineage = [...new Set([...other.lineage, ...ref.lineage])];
        } else manifest.items.push(ref);
      };
      let count = 0;
      for (const x of sources) {
        signal.throwIfAborted();
        await this.checkpoint?.(signal);
        progress(++count, sources.length, x.title);
        if (x.kind === 'collection') {
          manifest.upstream[x.via] = x.rev;
          if (!x.rev) manifest.gaps.push(x.title + ' · Waiting for first revision');
          for (const ref of x.refs) add({ ...ref, paths: ref.paths.map((p) => x.title + ' / ' + p) });
          manifest.gaps.push(...(x.gaps ?? []));
          continue;
        }
        let details;
        try {
          details = await this.one(x, options, signal, refresh || !!event);
        } catch (e) {
          signal.throwIfAborted();
          if (options.required || x.kind !== 'url') throw e;
          manifest.gaps.push(x.title + ' · ' + e.message);
          continue;
        }
        for (const w of details.warnings ?? []) manifest.gaps.push(x.title + ' · ' + w);
        const paths = [x.origin ? x.origin + ' / ' + x.title : 'Direct / ' + x.title];
        const linked = x.parent ? manifest.items.find((r) => r.id === x.parent) : undefined;
        if (x.parent && !linked) manifest.gaps.push(x.title + ' · Original URL revision changed. Check alignment.');
        const channels = s.all('SELECT address FROM fragments WHERE artifact=?', details.id).reduce((a, f) => {
          const key = f.address.split(' ')[0];
          if (['Transcript', 'Frame', 'Speech', 'Video', 'Audio'].includes(key)) a[key] = (a[key] ?? 0) + 1;
          return a;
        }, {});
        if (linked) {
          linked.channels = { ...linked.channels, ...channels };
          linked.attachments ??= [];
          linked.attachments.push(details.id);
        }
        add({
          ...details,
          parent: x.parent,
          channels,
          source: x.id,
          kind: x.kind,
          via: x.via,
          port: x.port,
          version: x.version,
          title: x.title,
          paths,
          url: x.kind === 'url' ? x.value : undefined,
          policy: x.policy,
          generated: x.generated,
          roots: x.roots ?? [details.digest],
          lineage: [x.id, ...(x.lineage ?? [])],
        });
      }
      signal.throwIfAborted();
      for (const source of manifest.items.filter((x) => x.url && x.attachments?.length)) {
        const refs = manifest.items.filter((x) => source.attachments.includes(x.id));
        source.timing = mediaTiming(s, refs);
        if (source.timing.startsWith('Timecode mismatch')) manifest.gaps.push(source.title + ' · ' + source.timing);
      }
      if (sources.length && manifest.items.length === 0 && sources.every((x) => x.kind === 'url'))
        throw Error(manifest.gaps[0] || 'Web sources unavailable.');
      return s.commit(node.id, rev, signature, manifest, !!event);
    } catch (e) {
      if (rev) s.fail(node.id, rev, e);
      throw e;
    }
  }
}
