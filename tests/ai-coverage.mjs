import { mkdtemp, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Workspace } from '../apps/desktop/ai-workspace.mjs';

const root = await mkdtemp(path.resolve('.local/qualification/ai-500-'));
const view = {
  space: {
    nodes: ['development', 'rag', 'study'].map((id) => ({ id, label: id, content: { typeId: 'forge.' + id } })),
    links: [
      { id: 'd', source: { nodeId: 'development' }, target: { nodeId: 'rag' }, dataType: 'EvidenceData' },
      { id: 'r', source: { nodeId: 'rag' }, target: { nodeId: 'study' }, dataType: 'ResearchContext' },
    ],
  },
};
const w = new Workspace(root, 'coverage', async () => view, { status: async () => ({ clients: [] }) });
w.notify = () => {};
try {
  w.s.set('rag', { semantic: false });
  const started = Date.now();
  for (let i = 1; i <= 500; i++) {
    const file = path.join(root, 'mesh-' + i + (i <= 497 ? '.obj' : '.gltf'));
    await writeFile(
      file,
      i <= 497
        ? 'v 0 0 0\nv 0 ' + i + ' 0\nv 1 0 0\nf 1 2 3\n'
        : JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'absent' + i + '.bin', byteLength: 128 }] })
    );
    await w.acq.add('development', { kind: 'file', value: file });
  }
  await w.sync();
  console.log('Ingest ms', Date.now() - started, 'Progress', [...w.progress]);
  const chat = w.createChat('study', 'Coverage', { mode: 'Evidence Only', all: true, field: 'triangles', limit: 1 });
  const query = Date.now();
  await w.handle({ id: 'study', chat, op: 'ask', question: 'Перечисли все модели и посчитай треугольники' });
  const c = w.turns(chat)[0].coverage;
  console.log(
    'A11',
    c.total,
    c.checked,
    c.unknown,
    'Elapsed query ms',
    Date.now() - query,
    'DB',
    (await stat(path.join(w.s.root, 'registry.sqlite'))).size
  );
  assert.deepEqual([c.total, c.checked, c.unknown], [500, 497, 3]);
  assert.equal(c.rows.filter((x) => x.status === 'Pass').length, 497);
  await writeFile(path.join(root, 'coverage.json'), JSON.stringify(c, null, 2));
  console.log(root);
} finally {
  await w.close();
}
