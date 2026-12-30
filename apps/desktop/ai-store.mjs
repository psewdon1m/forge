import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, realpathSync, existsSync } from 'node:fs';
import path from 'node:path';

export const hash = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest('hex');
export const decode = (text, fallback = {}) => {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
};
const json = JSON.stringify;
const schema = `
PRAGMA trusted_schema=OFF;
PRAGMA foreign_keys=ON;
PRAGMA journal_mode=DELETE;
PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS settings(id TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, owner TEXT, title TEXT, kind TEXT, value TEXT, policy TEXT, enabled INTEGER, modified INTEGER);
CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY, source TEXT, digest TEXT, body TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS by_digest ON artifacts(digest);
CREATE TABLE IF NOT EXISTS revisions(node TEXT, rev INTEGER,event TEXT, state TEXT, signature TEXT, manifest TEXT, created INTEGER, detail TEXT, PRIMARY KEY(node,rev),UNIQUE(node,event));
CREATE TABLE IF NOT EXISTS outbox(event TEXT PRIMARY KEY,node TEXT,rev INTEGER, delivered INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS fragments(id INTEGER PRIMARY KEY, artifact TEXT REFERENCES artifacts(id) ON DELETE CASCADE, pos INTEGER, address TEXT, text TEXT, data TEXT, UNIQUE(artifact,pos));
CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(text, tokenize='unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS vectors(fragment INTEGER REFERENCES fragments(id) ON DELETE CASCADE, model TEXT, vector BLOB, PRIMARY KEY(fragment, model));
CREATE TABLE IF NOT EXISTS edges(id TEXT PRIMARY KEY, artifact TEXT, a TEXT, b TEXT, relation TEXT, state TEXT, locator TEXT);
CREATE INDEX IF NOT EXISTS by_artifact ON edges(artifact);
CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, node TEXT, title TEXT, config TEXT, archived INTEGER DEFAULT 0, pinned INTEGER DEFAULT 0, updated INTEGER);
CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY, chat TEXT REFERENCES chats(id) ON DELETE CASCADE, body TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS by_chat ON turns(chat);
CREATE TABLE IF NOT EXISTS findings(id TEXT, version INTEGER, rag TEXT, body TEXT, created INTEGER, PRIMARY KEY(id,version));
CREATE TABLE IF NOT EXISTS publications(owner TEXT, port TEXT, version INTEGER, body TEXT, created INTEGER, PRIMARY KEY(owner,port,version));
CREATE TABLE IF NOT EXISTS revoked(id TEXT PRIMARY KEY, stamp INTEGER);
CREATE TABLE IF NOT EXISTS measures(id TEXT PRIMARY KEY,artifact TEXT, body TEXT);
`;

export function checkedDirectory(root, ...parts) {
  let dir = realpathSync(root);
  for (const part of parts) {
    if (!part || /[\\/:]/.test(part) || /^\.+$/.test(part)) throw Error('Invalid storage location.');
    dir = path.join(dir, part);
    if (!existsSync(dir)) mkdirSync(dir);
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(dir).toLowerCase() !== dir.toLowerCase())
      throw Error('Unsafe project storage.');
  }
  return dir;
}

export class ResearchStore {
  constructor(root) {
    this.root = checkedDirectory(root, '.forge', 'research');
    for (const dir of ['objects', 'artifacts', 'evidence', 'conversations', 'indexes', 'cache'])
      checkedDirectory(this.root, dir);
    const file = path.join(this.root, 'registry.sqlite');
    for (const name of readdirSync(this.root).filter((name) => name.toLowerCase().startsWith('registry.sqlite'))) {
      const item = lstatSync(path.join(this.root, name));
      if (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1) throw Error('Unsafe research database.');
    }
    this.db = new DatabaseSync(file, { allowExtension: false });
    this.db.exec(schema);
    this.run("UPDATE revisions SET state='failed',detail='Interrupted before publication' WHERE state='building'");
    this.generation = 0;
  }
  close() {
    this.db.close();
  }
  get(sql, ...args) {
    return this.db.prepare(sql).get(...args);
  }
  all(sql, ...args) {
    return this.db.prepare(sql).all(...args);
  }
  run(sql, ...args) {
    return this.db.prepare(sql).run(...args);
  }
  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  config(id) {
    return decode(this.get('SELECT value FROM settings WHERE id=?', id)?.value);
  }
  set(id, config) {
    this.run('INSERT OR REPLACE INTO settings VALUES(?,?)', id, json(config));
  }
  latest(node, rev) {
    const row = rev
      ? this.get("SELECT * FROM revisions WHERE node=? AND rev=? AND state='ready'", node, rev)
      : this.get("SELECT * FROM revisions WHERE node=? AND state='ready' ORDER BY rev DESC LIMIT 1", node);
    return row && { ...row, manifest: decode(row.manifest) };
  }
  history(node) {
    return this.all('SELECT rev,state,created,detail FROM revisions WHERE node=? ORDER BY rev DESC', node);
  }
  reserve(node, event, manifest) {
    const prior = this.get('SELECT rev,state FROM revisions WHERE node=? AND event=?', node, event);
    if (prior) return { ...prior, repeated: true };
    const rev = this.get('SELECT COALESCE(max(rev),0)+1 AS rev FROM revisions WHERE node=?', node).rev;
    this.run(
      "INSERT INTO revisions VALUES(?,?,?,'building','',?,?,?)",
      node,
      rev,
      event,
      json(manifest),
      Date.now(),
      'Preparing'
    );
    return { rev, state: 'building' };
  }
  fail(node, rev, error) {
    this.run(
      "UPDATE revisions SET state=?,detail=? WHERE node=? AND rev=? AND state='building'",
      error.name === 'AbortError' ? 'cancelled' : 'failed',
      String(error.message).slice(0, 400),
      node,
      rev
    );
  }
  commit(node, rev, signature, manifest, signal = false) {
    return this.transaction(() => {
      const row = this.get("SELECT event FROM revisions WHERE node=? AND rev=? AND state='building'", node, rev);
      if (!row) throw Error('Revision is no longer pending.');
      this.run(
        "UPDATE revisions SET state='ready',signature=?,manifest=?,detail=? WHERE node=? AND rev=?",
        signature,
        json(manifest),
        manifest.items.length + ' sources · ' + (manifest.gaps?.length ?? 0) + ' warnings',
        node,
        rev
      );
      if (signal) this.run('INSERT OR IGNORE INTO outbox(event,node,rev) VALUES(?,?,?)', row.event, node, rev);
      this.refreshFindings(node, rev, manifest);
      return this.latest(node, rev);
    });
  }
  allowed(ref) {
    return ![...(ref.lineage ?? []), ref.source, ref.id]
      .filter(Boolean)
      .some((key) => this.get('SELECT 1 FROM revoked WHERE id=?', key));
  }
  active(node, rev) {
    const current = this.latest(node, rev);
    if (!current) return { items: [], rev: 0, gaps: [] };
    const visible = current.manifest.items.filter((ref) => this.allowed(ref));
    const filtered = visible.length !== current.manifest.items.length;
    const items = filtered
      ? visible.map((ref) => {
          if (!ref.attachments) return ref;
          const copies = visible.filter((x) => ref.attachments.includes(x.id));
          return {
            ...ref,
            timing: undefined,
            attachments: copies.map((x) => x.id),
            channels: Object.assign({}, ...copies.map((x) => x.channels)),
          };
        })
      : visible;
    return {
      ...current.manifest,
      rev: current.rev,
      items,
      gaps: filtered ? ['Source access withdrawn.'] : current.manifest.gaps,
    };
  }
  artifact(id) {
    return decode(this.get('SELECT body FROM artifacts WHERE id=?', id)?.body);
  }
  fragments(id) {
    return this.all('SELECT * FROM fragments WHERE artifact=? ORDER BY pos', id).map((row) => ({
      ...row,
      data: decode(row.data),
    }));
  }
  indexFragment(id, pos, part) {
    const rowid = this.run(
      'INSERT INTO fragments(artifact,pos,address,text,data) VALUES(?,?,?,?,?)',
      id,
      pos,
      part.address,
      part.text,
      json(part.data ?? {})
    ).lastInsertRowid;
    this.run('INSERT INTO terms(rowid,text) VALUES(?,?)', rowid, part.text);
    const candidates = [
      ...new Set(part.text.match(/[\p{Lu}][\p{L}\d_-]{2,}|[\p{L}]*[A-Z]+[-_]?\d[\w.-]*/gu) ?? []),
    ].slice(0, 24);
    for (const token of candidates)
      this.run(
        'INSERT OR IGNORE INTO edges VALUES(?,?,?,?,?,?,?)',
        hash([id, pos, token]),
        id,
        part.address,
        token,
        'mentions',
        'observed',
        part.address
      );
    for (const edge of part.data?.relations ?? []) {
      if (typeof edge.from === 'string' && typeof edge.to === 'string')
        this.run(
          'INSERT OR IGNORE INTO edges VALUES(?,?,?,?,?,?,?)',
          hash([id, pos, edge]),
          id,
          edge.from,
          edge.to,
          String(edge.label ?? 'connected'),
          'observed',
          part.address
        );
    }
  }
  putArtifact(id, source, digest, record, blocks) {
    if (this.get('SELECT 1 FROM artifacts WHERE id=?', id)) return;
    this.transaction(() => {
      this.run('INSERT INTO artifacts VALUES(?,?,?,?,?)', id, source, digest, json(record), Date.now());
      let pos = 0;
      for (const part of blocks) {
        const chars = Array.from(String(part.text ?? ''));
        for (let i = 0; i < Math.max(1, chars.length); i += 1400) {
          this.indexFragment(id, pos++, {
            ...part,
            address: part.address + (i ? ' · +' + i : ''),
            text: chars.slice(i, i + 1500).join(''),
          });
        }
      }
    });
  }
  rebuild() {
    this.transaction(() => {
      this.run('DELETE FROM terms');
      this.run('INSERT INTO terms(rowid,text) SELECT id,text FROM fragments');
      this.run("INSERT INTO terms(terms) VALUES('integrity-check')");
    });
  }
  revoke(source, purge) {
    this.generation++;
    this.transaction(() => {
      this.run('INSERT OR REPLACE INTO revoked VALUES(?,?)', source, Date.now());
      this.run('UPDATE sources SET enabled=0 WHERE id=?', source);
      const related = (body) => !this.allowed({ lineage: body.lineage ?? [] });
      const changedChats = new Set();
      for (const row of this.all('SELECT rowid,chat,body FROM turns')) {
        if (related(decode(row.body)) || changedChats.has(row.chat)) {
          changedChats.add(row.chat);
          this.run(
            'UPDATE turns SET body=? WHERE rowid=?',
            json({ blocked: true, answer: 'Source access withdrawn.' }),
            row.rowid
          );
        }
      }
      for (const id of changedChats) this.run("UPDATE chats SET config='{}', title='Access withdrawn' WHERE id=?", id);
      for (const row of this.all('SELECT id FROM sources WHERE enabled=1')) {
        if (related(this.config('derived:' + row.id))) this.run('UPDATE sources SET enabled=0 WHERE id=?', row.id);
      }
      for (const table of ['publications', 'findings']) {
        for (const row of this.all('SELECT rowid,body FROM ' + table))
          if (related(decode(row.body)))
            this.run(
              'UPDATE ' + table + ' SET body=? WHERE rowid=?',
              json({ blocked: true, status: 'withdrawn' }),
              row.rowid
            );
      }
      if (purge) {
        this.run('DELETE FROM sources WHERE id=?', source);
        for (const row of this.all('SELECT id FROM artifacts WHERE source=?', source)) {
          this.run('DELETE FROM terms WHERE rowid IN (SELECT id FROM fragments WHERE artifact=?)', row.id);
          this.run('DELETE FROM edges WHERE artifact=?', row.id);
          this.run('DELETE FROM measures WHERE artifact=?', row.id);
          this.run('DELETE FROM artifacts WHERE id=?', row.id);
        }
      }
    });
  }
  findings(rag) {
    return this.all(
      'SELECT * FROM findings WHERE rag=? AND (id,version) IN (SELECT id,max(version) FROM findings GROUP BY id) ORDER BY created DESC',
      rag
    )
      .map((r) => ({ ...decode(r.body), id: r.id, version: r.version, created: r.created }))
      .filter((f) => !f.blocked && this.allowed(f));
  }
  saveFinding(rag, body) {
    const id = body.id || randomUUID();
    const ver = this.get('SELECT COALESCE(max(version),0)+1 AS v FROM findings WHERE id=?', id).v;
    this.run('INSERT INTO findings VALUES(?,?,?,?,?)', id, ver, rag, json(body), Date.now());
    return id;
  }
  refreshFindings(rag, rev, manifest) {
    const ids = new Set(manifest.items.map((r) => r.id));
    for (const f of this.findings(rag)) {
      if (f.status === 'withdrawn') continue;
      const changed = f.basis?.some((id) => !ids.has(id));
      const extra = manifest.items.some((ref) => !f.scope?.includes(ref.id));
      if (changed || extra) {
        const status = changed ? 'Review again' : f.type === 'Question' ? 'New evidence' : 'Scope expanded';
        if (f.status !== status) this.saveFinding(rag, { ...f, status, reviewAt: rev });
      }
    }
  }
  publish(owner, port, value) {
    const v = this.get(
      'SELECT COALESCE(max(version),0)+1 AS v FROM publications WHERE owner=? AND port=?',
      owner,
      port
    ).v;
    this.run('INSERT INTO publications VALUES(?,?,?,?,?)', owner, port, v, json(value), Date.now());
    return v;
  }
  published(owner, port) {
    const row = this.get(
      'SELECT * FROM publications WHERE owner=? AND port=? ORDER BY version DESC LIMIT 1',
      owner,
      port
    );
    const data = decode(row?.body);
    if (!row || data.blocked || !this.allowed(data)) return null;
    return { ...data, version: row.version };
  }
}
