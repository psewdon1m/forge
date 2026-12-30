import { hash, decode } from './ai-store.mjs';
import { strictest } from './ai-acquisition.mjs';

const distinct = (a) => [...new Set(a)];
const floats = (buf) => new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
function cosine(a, b) {
  let xy = 0,
    xx = 0,
    yy = 0;
  if (a.length !== b.length) return 0;
  for (let i = 0; i < a.length; i++) {
    xy += a[i] * b[i];
    xx += a[i] ** 2;
    yy += b[i] ** 2;
  }
  return xy / Math.sqrt(xx * yy) || 0;
}
export function compare(a, b) {
  const changed = [];
  const sources = new Map(a.items.map((x) => [x.source, x]));
  for (const x of b.items) {
    const old = sources.get(x.source);
    if (old?.id !== x.id)
      changed.push({ change: old ? 'Changed' : 'Added', title: x.title, before: old?.id, after: x.id });
    sources.delete(x.source);
  }
  for (const x of sources.values()) changed.push({ change: 'Removed', title: x.title, before: x.id });
  return changed;
}
export function verify(answer, hits) {
  const evidence = hits.map((h) => h.text + ' ' + h.address).join(' ');
  const warnings = [];
  for (const [, key] of answer.matchAll(/\[(\d+)\]/g))
    if (!hits[+key - 1]) warnings.push('Unknown citation [' + key + ']');
  for (const [, quote] of answer.matchAll(/["«“]([^"»”\n]{10,})["»”]/g))
    if (!evidence.includes(quote)) warnings.push('Quote not matched · ' + quote.slice(0, 100));
  for (const match of answer
    .replace(/\[\d+\]/g, '')
    .matchAll(/(?<![\p{L}\d])\d+(?:[.,]\d+)?\s*(?:[Kk]?[Hh]z|Гц|dBFS|mm|мм|kg|кг|%)?/gu)) {
    const value = match[0].trim();
    if (!evidence.replaceAll(',', '.').includes(value.replaceAll(',', '.'))) warnings.push('Check value · ' + value);
  }
  if (hits.length && !/\[\d+\]/.test(answer)) warnings.push('Uncited interpretation');
  return distinct(warnings);
}
export class Retrieval {
  constructor(store, worker) {
    this.s = store;
    this.worker = worker;
  }
  scope(rag, rev, selected) {
    const m = this.s.active(rag, rev);
    m.items = m.items
      .filter((x) => !Array.isArray(selected) || selected.includes(x.id))
      .map((x) => {
        const current = x.lineage
          .map(
            (id) =>
              this.s.get('SELECT policy FROM sources WHERE id=?', id)?.policy ??
              this.s.config('policy:' + id.split('/')[0]).value
          )
          .filter(Boolean);
        return { ...x, policy: strictest([x.policy, ...current]) };
      });
    return m;
  }
  async index(scope, signal, update = () => {}, rebuild = false) {
    const staged = [];
    for (const kind of ['text', 'visual']) {
      const rows = [];
      for (const ref of scope.items) {
        if (!this.s.allowed(ref)) continue;
        for (const f of this.s.all(
          'SELECT id,text,data FROM fragments WHERE artifact=? AND id NOT IN (SELECT fragment FROM vectors WHERE model=?)',
          ref.id,
          rebuild ? '' : kind
        )) {
          const value = kind === 'text' ? f.text : decode(f.data).preview;
          if (value?.trim()) rows.push({ id: f.id, value });
        }
      }
      for (let i = 0; i < rows.length; i += 24) {
        signal.throwIfAborted();
        const batch = rows.slice(i, i + 24);
        await this.checkpoint?.(signal);
        update(kind, i, rows.length);
        const embeddings = await this.worker.submit({ op: 'vectors', kind, values: batch.map((x) => x.value) }, signal);
        signal.throwIfAborted();
        const write = () =>
          embeddings.forEach((v, k) =>
            this.s.run('INSERT OR REPLACE INTO vectors VALUES(?,?,?)', batch[k].id, kind, Buffer.from(v, 'base64'))
          );
        if (rebuild) staged.push(write);
        else this.s.transaction(write);
      }
    }
    if (rebuild)
      this.s.transaction(() => {
        signal.throwIfAborted();
        for (const write of staged) write();
      });
  }
  graph(scope) {
    const edges = [];
    for (const ref of scope.items) {
      for (const e of this.s.all('SELECT * FROM edges WHERE artifact=?', ref.id)) {
        edges.push({ ...e, title: ref.title, source: ref.source });
      }
    }
    return edges;
  }
  coverage(scope, field = 'triangles', limit = null) {
    const rows = [];
    for (const ref of scope.items) {
      const f = this.s
        .fragments(ref.id)
        .find((f) => f.address === 'Geometry' || (field === 'peakHz' && f.data.peakHz != null));
      if (
        !f &&
        !(
          field === 'peakHz'
            ? /\.(wav|flac|m4a|mp3|mp4|ogg)$/i
            : /\.(obj|fbx|gltf|glb|off|ply|stl|blend|step|stp|iges|igs|brep|usd[azc]?)$/i
        ).test(ref.title)
      )
        continue;
      const value = f?.data[field];
      rows.push({
        title: ref.title,
        artifact: ref.id,
        fragment: f?.id,
        value: value ?? null,
        reason: value == null ? (ref.warnings?.[0] ?? 'No measurement') : undefined,
        status: value == null ? 'Unknown' : limit == null ? 'Measured' : value <= limit ? 'Pass' : 'Over',
      });
    }
    rows.sort((a, b) => (a.value ?? Infinity) - (b.value ?? Infinity));
    return {
      field,
      limit,
      rows,
      total: rows.length,
      checked: rows.filter((x) => x.value != null).length,
      unknown: rows.filter((x) => x.value == null).length,
    };
  }
  async search(scope, question, options, signal) {
    const tokens = distinct(question.toLowerCase().match(/[\p{L}\d_]+/gu) ?? []).slice(0, 30);
    const query = tokens.map((t) => '"' + t + '"').join(' OR ');
    const ranks = new Map();
    const allowed = new Map(scope.items.map((x) => [x.id, x]));
    const rows = [];
    for (const ref of scope.items) {
      if (query)
        for (const hit of this.s.all(
          'SELECT terms.rowid,bm25(terms) AS rank FROM terms JOIN fragments f ON f.id=terms.rowid WHERE terms MATCH ? AND f.artifact=? ORDER BY rank LIMIT 60',
          query,
          ref.id
        ))
          ranks.set(hit.rowid, hit.rank);
      for (const row of this.s.all('SELECT id,artifact,address,text,pos FROM fragments WHERE artifact=?', ref.id))
        rows.push(row);
    }
    const semantic = new Map(),
      visual = new Map(),
      gaps = [];
    for (const kind of ['text', 'visual']) {
      if (options.exact || !rows.length || !this.s.get('SELECT 1 FROM vectors WHERE model=?', kind)) continue;
      try {
        const image =
          kind === 'visual' && options.similar
            ? this.s.get(
                'SELECT * FROM vectors JOIN fragments ON fragment=id WHERE fragment=? AND model=?',
                options.similar,
                'visual'
              )
            : null;
        const q =
          image && allowed.has(image.artifact)
            ? floats(image.vector)
            : floats(
                Buffer.from(
                  (
                    await this.worker.submit(
                      { op: 'vectors', kind: kind === 'visual' ? 'caption' : 'text', values: [question] },
                      signal
                    )
                  )[0],
                  'base64'
                )
              );
        signal.throwIfAborted();
        for (const ref of scope.items)
          for (const v of this.s.all(
            'SELECT fragment,vector FROM vectors JOIN fragments ON fragment=id WHERE artifact=? AND model=?',
            ref.id,
            kind
          )) {
            (kind === 'text' ? semantic : visual).set(v.fragment, cosine(q, floats(v.vector)));
          }
      } catch (e) {
        signal.throwIfAborted();
        gaps.push(kind + ' · ' + e.message);
      }
    }
    const edges = this.graph(scope).filter((x) => x.state !== 'rejected');
    const relevant = new Set(tokens);
    const linked = new Set();
    for (let i = 0; i < 3; i++)
      for (const e of edges) {
        if ([e.a, e.b].some((n) => relevant.has(n.toLowerCase()) || question.toLowerCase().includes(n.toLowerCase()))) {
          relevant.add(e.a.toLowerCase());
          relevant.add(e.b.toLowerCase());
          linked.add(e.artifact + '|' + e.locator);
        }
      }
    const field =
      options.field ||
      (/vert|вершин|вертекс/i.test(question)
        ? 'vertices'
        : /instanc|экземпляр/i.test(question)
          ? 'instancedTriangles'
          : /спектр|частот|peak|hz|гц/i.test(question)
            ? 'peakHz'
            : 'triangles');
    const exhaustive = options.all || /(\b(all|every)\b|вс[еёх]|кажд|полный список)/iu.test(question);
    const metrics = /vert|вершин|вертекс|полигон|треугол|triang|частот|спектр|peak|гц/i.test(question);
    const coverage = exhaustive || metrics ? this.coverage(scope, field, options.limit) : null;
    const hits = [],
      used = new Set();
    for (const f of rows) {
      const ref = allowed.get(f.artifact);
      const t = (f.text + ' ' + ref.title + ' ' + f.address).toLowerCase();
      const exact = t.includes(question.toLowerCase()) && question.trim().length > 2;
      const lexical = ranks.has(f.id);
      const sem = semantic.get(f.id) ?? 0,
        vis = visual.get(f.id) ?? 0;
      const graph = linked.has(f.artifact + '|' + f.address);
      const measure = metrics && (field === 'peakHz' ? f.address.startsWith('Audio') : f.address === 'Geometry');
      const score =
        (exact ? 6 : 0) +
        (lexical ? 1 + Math.min(0.7, -ranks.get(f.id) * 0.2) : 0) +
        tokens.filter((x) => t.includes(x)).length * 0.18 +
        (graph ? 0.38 : 0) +
        (measure ? 3 : 0) +
        Math.max(0, sem) * 1.9 +
        Math.max(0, vis - 0.15) * 7;
      const how = [
        exact && 'Exact',
        lexical && 'BM25',
        sem > 0.16 && 'Semantic',
        vis > 0.17 && 'Visual similarity',
        graph && 'Graph',
        measure && 'Measurement',
      ].filter(Boolean);
      if (how.length || scope.items.length === 1 || exhaustive) hits.push({ ...f, title: ref.title, score, how });
    }
    hits.sort((a, b) => b.score - a.score);
    const unique = hits.filter((f) => {
      const key = hash([f.text, f.address]);
      if (used.has(key)) return false;
      used.add(key);
      return true;
    });
    const selected = unique.slice(0, Math.min(100, options.count || 12));
    for (const hit of selected.slice(0, 4)) {
      const next = rows.find((f) => f.artifact === hit.artifact && f.pos === hit.pos + 1);
      if (next && !selected.some((f) => f.id === next.id))
        selected.push({ ...next, title: hit.title, how: ['Neighbour'] });
    }
    return {
      hits: selected,
      gaps,
      coverage,
      independent: distinct(selected.flatMap((f) => allowed.get(f.artifact).roots)).length,
    };
  }
}

export function disagree(left, right) {
  const parse = (text) => {
    const clean = text.replace(/\[\d+\]/g, '').replace(/[*_]/g, '');
    const groups = new Map();
    const numbers = [
      ...clean.matchAll(
        /(?<![\p{L}\d-])(\d+(?:[.,]\d+)?)\s*(k?hz|к?гц|dbfs|mm|мм|kg|кг|fps|triangles?|vertices|%)(?!\p{L})/giu
      ),
    ];
    for (const [, raw, u] of numbers) {
      const key = u.toLowerCase().replace('кгц', 'khz').replace('гц', 'hz').replace('кг', 'kg').replace('мм', 'mm');
      const unit = key === 'khz' ? 'hz' : key;
      const value = Number(raw.replace(',', '.')) * (key === 'khz' ? 1000 : 1);
      if (!groups.has(unit)) groups.set(unit, new Set());
      groups.get(unit).add(value);
    }
    if (!numbers.length && /^\s*\d+(?:[.,]\d+)?\s*$/.test(clean))
      groups.set('number', new Set([Number(clean.replace(',', '.'))]));
    return groups;
  };
  const a = parse(left),
    b = parse(right);
  for (const [u, values] of a) {
    const others = b.get(u);
    if (others && ![...values].some((n) => others.has(n))) return true;
  }
  return false;
}
