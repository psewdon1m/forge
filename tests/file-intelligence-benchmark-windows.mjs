import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const evidence = path.join(root, '.local', 'qualification');
await mkdir(evidence, { recursive: true });
const run = await mkdtemp(path.join(evidence, 'fi-quick-'));
const title = 'Quick inspection benchmark';
const executable = process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local', 'bin', 'forge-core.exe');
const baseline = process.env.FORGE_DEV_CORE_BASELINE;
const variants = [
  ...(baseline ? [{ label: 'baseline', executable: baseline }] : []),
  { label: 'candidate', executable },
];

function percentile95(samples) {
  return Number([...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1].toFixed(2));
}

const png = await readFile(path.join(root, 'tests', 'fixtures', 'forge-test-grid.png'));
async function prepare(variant) {
  const projectTitle = title + ' ' + variant.label;
  const project = path.join(run, projectTitle);
  const request = async command => {
    const result = await variant.core.request(command);
    assert.equal(result.ok, true, JSON.stringify(result.error));
    return result.value;
  };
  await request({ kind: 'createIn', parent: run, title: projectTitle });
  await Promise.all([
    writeFile(path.join(project, 'sample.png'), png),
    writeFile(path.join(project, 'sample.csv'), 'name,value\nRed,1\nGreen,2\nBlue,3\n'),
    writeFile(path.join(project, 'sample.json'), '{"metadata":{"tag":"sample"},"values":[1,2,3]}\n'),
    writeFile(path.join(project, 'sample.md'), '# Sample\n\nStable benchmark text.\n'),
  ]);
  let revision = (await request({ kind: 'view' })).revision;
  async function apply(change) {
    await request({ kind: 'apply', request: { baseRevision: revision, operationId: randomUUID(), change } });
    revision += 1;
  }
  async function portal(kind) {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x: 0, y: 0 },
      content: { kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
    return id;
  }
  const directory = await portal('directory');
  const fresh = [], repeated = [];
  let algorithm;
  const trial = async warmup => {
    const targetId = await portal('metadata');
    await apply({ kind: 'connect', id: randomUUID(),
      source: { nodeId: directory, portId: 'files' }, target: { nodeId: targetId, portId: 'files' } });
    for (const times of [fresh, repeated]) {
      const start = performance.now();
      const result = await request({ kind: 'runMetadata', request: { targetId, baseRevision: revision, operationId: randomUUID() } });
      if (!warmup) times.push(performance.now() - start);
      assert.equal(result.itemCount, 4);
      algorithm = result.algorithm;
    }
  };
  const report = () => ({ executable: variant.executable, algorithm, corpus: ['PNG', 'CSV', 'JSON', 'Markdown'],
    observations: fresh.length, freshP95Ms: percentile95(fresh), repeatedP95Ms: percentile95(repeated), fresh, repeated });
  return { label: variant.label, report, trial };
}

try {
  const ready = [];
  for (const variant of variants) {
    variant.core = new CoreClient(variant.executable);
    ready.push(await prepare(variant));
  }
  for (let i = 0; i < (baseline ? 44 : 22); i++) {
    const order = i % 2 === 0 ? ready : [...ready].reverse();
    for (const target of order) await target.trial(i < (baseline ? 4 : 2));
  }
  const report = baseline ? Object.fromEntries(ready.map(target => [target.label, target.report()])) : ready[0].report();
  await writeFile(path.join(run, 'benchmark.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ run, ...report }));
} finally {
  for (const variant of variants) variant.core?.close();
}
