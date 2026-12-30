import { CoreClient } from '../apps/desktop/core-client.mjs';
import { Workspace } from '../apps/desktop/ai-workspace.mjs';
import { Connections } from '../apps/desktop/ai-connectors.mjs';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, readFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const run = await mkdtemp(path.resolve('.local/qualification/ai-core-'));
const dir = path.join(run, 'Mixed');
const core = new CoreClient(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.resolve('.local/bin/forge-core-ai.exe'));
const request = async (cmd) => {
  const r = await core.request(cmd);
  if (!r.ok) throw Error(cmd.kind + ' ' + JSON.stringify(r.error));
  return r.value;
};
const view = () => request({ kind: 'view', renderEditorOutputs: false });
const apply = async (change) =>
  request({ kind: 'apply', request: { baseRevision: (await view()).revision, operationId: randomUUID(), change } });
const connect = (from, output, to, input) =>
  apply({
    kind: 'connect',
    id: randomUUID(),
    source: { nodeId: from, portId: output },
    target: { nodeId: to, portId: input },
  });
let pos = 0;
async function add(type, payload = {}) {
  const id = randomUUID();
  await apply({
    kind: 'add',
    node: {
      id,
      label: type,
      position: { x: (pos += 400), y: 100 },
      content:
        type === 'note'
          ? { kind: 'note', text: 'On Space ZX-418' }
          : {
              kind: 'portal',
              typeId: 'forge.' + type,
              plainId: randomUUID(),
              schemaVersion: 1,
              payload: JSON.stringify(payload),
            },
    },
  });
  return id;
}
let w;
const conn = new Connections(path.join(run, 'profile'));
try {
  await request({ kind: 'createIn', parent: run, title: 'Mixed' });
  const folder = path.join(dir, 'media');
  await mkdir(folder);
  await writeFile(path.join(folder, 'file.txt'), 'One original');
  const directory = await add('directory', { folder: ['media'] });
  const pool = await add('pool', null);
  const urls = await add('sources', { links: [{ url: 'https://example.org/' }] });
  const note = await add('note');
  const dataset = await add('dataset', {
    workbook: {
      title: 'Costs',
      sheets: [
        {
          name: 'Source',
          header: true,
          columns: [{ name: 'URL', kind: 'string' }],
          rows: [{ id: randomUUID(), cells: ['http://127.0.0.1:1/no'] }],
        },
      ],
    },
  });
  const a = randomUUID(),
    b = randomUUID();
  const graph = await add('scheme', {
    viewport: { x: 0, y: 0, zoom: 1 },
    elements: [a, b].map((id, i) => ({
      id,
      kind: 'rectangle',
      position: { x: i * 200, y: 30 },
      width: 146,
      height: 76,
      text: i ? 'Light' : 'Camera',
    })),
    lines: [{ id: randomUUID(), from: a, to: b, route: 'orthogonal', text: 'Key' }],
  });
  const dev = await add('development'),
    rag = await add('rag'),
    study = await add('study');
  await connect(directory, 'files', pool, 'assets');
  await connect(pool, 'out', dev, 'sources');
  await connect(urls, 'links', dev, 'sources');
  await connect(note, 'text', dev, 'sources');
  await connect(dev, 'data', rag, 'data');
  await connect(dataset, 'rows', rag, 'data');
  await connect(graph, 'graph', rag, 'data');
  await connect(rag, 'context', study, 'context');
  const v = await view();
  console.log(v.space.links.map((l) => l.dataType));
  w = new Workspace(dir, v.space.projectId, request, conn);
  w.notify = () => {};
  await w.acq.add(dev, { kind: 'file', value: path.join(folder, 'file.txt') });
  await w.acq.add(dev, { kind: 'url', value: 'https://example.org/' });
  await w.sync();
  const s = w.s;
  const data = s.active(rag);
  console.log(
    run,
    'A02',
    data.items.map((x) => [x.title, x.paths]),
    data.gaps,
    [...w.progress]
  );
  assert.equal(data.items.length, 5);
  const scheme = data.items.find((x) => x.title === 'scheme');
  assert.ok(s.fragments(scheme.id).some((f) => f.address.startsWith('Element') && f.text.includes('Camera')));
  assert.ok(w.r.graph(data).some((e) => e.a === a && e.b === b));
  console.log('A07 Schematic · native Elements and Key edge verified');
  assert.equal(data.items.filter((x) => x.paths.length === 2).length, 2);
  assert.ok(data.items.some((x) => s.fragments(x.id)[0].text.includes('127.0.0.1')));
  const chat = w.createChat(study, 'Evidence', { mode: 'Evidence Only' });
  await w.handle({ op: 'ask', id: study, chat, question: 'ZX-418' });
  const count = s.get('SELECT COUNT(*) n FROM artifacts').n;
  await rename(path.join(folder, 'file.txt'), path.join(folder, 'moved.txt'));
  await w.sync();
  assert.equal(s.get('SELECT COUNT(*) n FROM artifacts').n, count);
  await w.close();
  const archive = await request({ kind: 'archiveProject', baseRevision: (await view()).revision });
  const restored = path.join(run, 'Restored');
  await request({ kind: 'close' });
  await request({ kind: 'restoreArchive', path: path.join(dir, archive), destination: restored });
  const after = await view();
  w = new Workspace(restored, after.space.projectId, request, conn);
  assert.ok(w.turns(chat)[0].answer.includes('ZX-418'));
  assert.equal(w.s.active(rag).items.length, 5);
  const hit = await w.r.search(w.s.active(rag), 'ZX-418', {}, new AbortController().signal);
  assert.ok(hit.hits.length);
  assert.ok((await w.handle({ id: study, chat, op: 'preview', artifact: hit.hits[0].artifact })).blocks.length);
  console.log('A05 A23 rename, archive and restore, citations and local retrieval OK', archive);
} finally {
  await w?.close();
  await core.close();
  conn.close();
}
