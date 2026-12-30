// Execute notebook cells locally against an actual Forge job. No account or network required.
import { Workspace } from '../apps/desktop/ai-workspace.mjs';
import { installPath } from '../apps/desktop/ai-runtime.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
const run = await mkdtemp(path.resolve('.local/qualification/notebook-'));
const view = {
  space: {
    nodes: ['development', 'rag'].map((id) => ({ id, content: { typeId: 'forge.' + id } })),
    links: [{ id: 'link', dataType: 'EvidenceData', source: { nodeId: 'development' }, target: { nodeId: 'rag' } }],
  },
};
const output = path.join(run, 'forge-result.json');
const w = new Workspace(
  run,
  'test',
  async () => view,
  {},
  {
    confirm: async () => true,
    save: async (name) => path.join(run, name),
    pick: async () => [output],
  }
);
const act = (op) => w.handle({ id: 'rag', op });
try {
  w.notify = () => {};
  w.s.set('rag', { semantic: false });
  const hidden = await w.acq.add('development', { kind: 'text', value: 'PRIVATE-MARKER' });
  await w.sync();
  await assert.rejects(act('export'), /Local Only/);

  await w.acq.add('development', { kind: 'text', value: 'Камера ZX-418. Проверка ZX-418.', policy: 'Cloud Allowed' });
  await w.sync();
  const selected = w.s
    .active('rag')
    .items.filter((x) => x.source !== hidden)
    .map((x) => x.id);
  await w.handle({ id: 'rag', op: 'export', selected, task: 'Word counts' });
  assert.ok(!(await readFile(path.join(run, 'forge-job.json'), 'utf8')).includes('PRIVATE'));
  const notebook = JSON.parse(await readFile('scripts/forge-notebook.ipynb', 'utf8'));
  const script = notebook.cells
    .filter((x) => x.cell_type === 'code')
    .map((x) => x.source.join(''))
    .join('\n');
  console.log(
    execFileSync(path.join(installPath, 'Scripts/python.exe'), ['-I', '-c', script], {
      cwd: run,
      windowsHide: true,
      encoding: 'utf8',
    })
  );
  const reply = JSON.parse(await readFile(output, 'utf8'));
  assert.ok(reply.text.includes('zx-418 × 2') && !reply.text.includes('PRIVATE'));
  assert.throws(() => w.importResult({ ...reply, rev: 0 }, 'rag', w.s.active('rag')));
  await act('import');
  assert.equal(w.s.findings('rag')[0].text, reply.text);
  await assert.rejects(act('import'));
  console.log(
    'A24 Local Only blocked, job SHA-256 verified by notebook, Cyrillic terms computed, matching import only, duplicate rejected.'
  );
} finally {
  await w.close();
}
