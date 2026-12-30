// Exercise the actual file decoders and repeat a project after closing the workspace.
import { Workspace } from '../apps/desktop/ai-workspace.mjs';
import { Connections } from '../apps/desktop/ai-connectors.mjs';
import { installPath } from '../apps/desktop/ai-runtime.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const run = await mkdtemp(path.resolve('.local/qualification/ai-continuity-'));
const file = (name) => path.join(run, name);
const root = file('project');
await mkdir(root);
const clients = new Connections(file('profile'));
execFileSync(path.join(installPath, 'Scripts/python.exe'), ['tests/ai-fixtures.py', run], { windowsHide: true });
execFileSync(
  path.join(installPath, 'Scripts/python.exe'),
  [
    '-I',
    '-c',
    [
      'import sys, numpy as np, wave, pptx',
      'from pathlib import Path',
      'from pptx.util import Inches',
      'root=Path(sys.argv[1])',
      'for threshold in [50000,35000]:',
      '    deck=pptx.Presentation()',
      '    for _ in range(8): slide=deck.slides.add_slide(deck.slide_layouts[6])',
      '    slide.shapes.add_textbox(Inches(1),Inches(1),Inches(6),Inches(1)).text=f"Orion triangle limit per object: {threshold}"',
      '    deck.save(root/f"brief-{threshold}.pptx")',
      'with wave.open(str(root/"hum.wav"),"wb") as out:',
      '    out.setparams((1,2,48000,0,"NONE","NONE"))',
      '    out.writeframes((np.sin(2*np.pi*50*np.arange(240000)/48000)*16000).astype("<i2").tobytes())',
    ].join('\n'),
    run,
  ],
  { windowsHide: true }
);
const manifest = {
  asset: { version: '2.0' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  buffers: [{ uri: 'missing.bin', byteLength: 36 }],
  bufferViews: [{ buffer: 0, byteLength: 36 }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
};
await writeFile(file('missing.gltf'), JSON.stringify(manifest));
await writeFile(file('missing.bin'), Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer));
for (const [name, count] of [
  ['A.obj', 42000],
  ['B.obj', 56000],
]) {
  const faces = Array.from({ length: count }, (_, i) => 'f 1 ' + (2 + i) + ' ' + (3 + i)).join('\n');
  const vertex = Array.from({ length: count + 1 }, (_, i) => 'v ' + (i + 1) + ' 1 0').join('\n');
  await writeFile(file(name), 'v 0 0 0\n' + vertex + '\n' + faces + '\n');
}
const view = {
  space: {
    nodes: ['development', 'rag', 'study', 'agent'].map((id) => ({
      id,
      label: id,
      content: { typeId: 'forge.' + id },
    })),
    links: [
      ['development', 'rag', 'EvidenceData'],
      ['rag', 'study', 'ResearchContext'],
      ['rag', 'agent', 'ResearchContext'],
    ].map(([source, target, dataType]) => ({
      id: source + target,
      source: { nodeId: source },
      target: { nodeId: target },
      dataType,
    })),
  },
};
const open = () => {
  const w = new Workspace(root, 'test', async () => view, clients, {
    confirm: async () => true,
    pick: async () => [file('missing.bin')],
  });
  w.notify = () => {};
  return w;
};
let w = open();
const act = (id, op, extra = {}) => w.handle({ id, op, ...extra });
const source = (name) => w.acq.add('development', { kind: 'file', value: file(name) });
const ask = (chat, question) => act('study', 'ask', { chat, question });
const pulse = async (event) => {
  await w.receive(view, view.space.nodes[0], w.request, event, new AbortController().signal);
  await w.sync();
};
try {
  w.s.set('development', { mode: 'Snapshot', depth: 'Custom', custom: { speech: false, ocr: false } });
  w.s.set('rag', { semantic: false });
  const old = await source('brief-50000.pptx');
  for (const name of ['A.obj', 'B.obj', 'missing.gltf', 'table.docx', 'notes.srt', 'hum.wav']) await source(name);
  await w.sync();
  assert.equal(w.s.active('development').rev, 0);
  await pulse('shot-1');
  const chat = await act('study', 'new');
  const question = 'Orion triangle limit per object';
  await act('study', 'chat', { chat, value: { mode: 'Evidence Only', all: true, field: 'triangles', limit: 50000 } });
  const turn = await ask(chat, question);
  const first = w.turns(chat)[0];
  assert.match(first.answer, /50000/);
  assert.match(first.answer, /Slide 8/);
  assert.deepEqual(
    first.coverage.rows.map((x) => [x.value, x.status]),
    [
      [42000, 'Pass'],
      [56000, 'Over'],
      [null, 'Unknown'],
    ]
  );
  console.log(
    'A12 r1',
    first.coverage.rows.map((x) => [x.title, x.value, x.status])
  );
  await act('study', 'finding', { chat, kind: 'Question', text: question });
  await act('study', 'finding', { chat, kind: 'Decision', text: 'A fits the limit.', turn });
  await act('development', 'remove', { source: old });
  await act('development', 'attach', { artifact: first.coverage.rows[2].artifact });
  await source('brief-35000.pptx');
  await source('scene.avi');
  await w.sync();
  assert.equal(w.s.active('rag').rev, first.rev);
  await pulse('shot-2');
  const a = w.s.active('rag').items.find((x) => x.title === 'A.obj');
  assert.equal(a.id, w.s.active('rag', first.rev).items.find((x) => x.title === 'A.obj').id);
  const final = w.s.active('rag').rev;
  await act('study', 'chat', { chat, value: { limit: 35000 } });
  await ask(chat, question);
  const latest = w.turns(chat).at(-1);
  assert.equal(latest.coverage.rows[0].value, 1);
  assert.equal(latest.coverage.checked, 3);
  assert.equal(latest.coverage.rows[1].value - latest.coverage.limit, 7000);
  assert.equal(latest.coverage.rows[1].status, 'Over');
  assert.match(latest.answer, /35000/);
  console.log('A12 r2 limit 35000, A over by 7000, reused geometry', first.rev, final);
  await act('study', 'chat', { chat, value: { revision: 'Pinned', rev: first.rev } });
  await ask(chat, question);
  assert.doesNotMatch(w.turns(chat).at(-1).answer, /35000/);
  await act('study', 'chat', { chat, value: { revision: 'Compare', before: first.rev, rev: final } });
  await ask(chat, question);
  const comparison = w.turns(chat).at(-1);
  for (const term of ['50000', '35000']) assert.ok(comparison.answer.includes(term));
  assert.equal(comparison.changes.length, 4);
  assert.equal(first.rev, 1);
  assert.equal(final, 2);
  console.log('A12 C verified from separate buffer and old revision still unavailable');
  const hum = w.s.active('rag').items.find((x) => x.title === 'hum.wav');
  const sample = await act('study', 'measure', { chat, artifact: hum.id, options: { start: 1, end: 3 } });
  assert.equal(sample.blocks[0].data.peakHz, 50);
  assert.equal(w.s.active('rag').rev, final);
  const next = await act('study', 'branch', { chat, turn: latest.id, target: 'agent' });
  assert.equal(w.turns(next)[0].answer, latest.answer);
  await w.close();
  w = open();
  const unknown = [];
  w.acq.decodeFile = async (name) => {
    unknown.push(name);
    throw Error('Unexpected decoding');
  };
  await w.sync();
  const fresh = await act('study', 'new');
  await act('study', 'chat', { chat: fresh, value: { mode: 'Evidence Only', model: 'Extract' } });
  await ask(fresh, question);
  assert.equal((await act('study', 'state', { chat: fresh })).findings.length, 2);
  assert.equal(w.turns(chat).length, 4);
  assert.deepEqual(unknown, []);
  assert.equal(w.s.active('rag').rev, final);
  console.log('A12 compare, pinned, 50 Hz interval, Agent branch, findings in new chat and reopen without decoding OK');
} finally {
  await w.close();
  clients.close();
}
