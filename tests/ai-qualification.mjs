// Explicit local qualification. Use --accounts to include neutral, synthetic subscription probes.
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, readFile, stat, writeFile, cp, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Workspace } from '../apps/desktop/ai-workspace.mjs';
import { Connections, AgentActions } from '../apps/desktop/ai-connectors.mjs';
import { sense, installPath } from '../apps/desktop/ai-runtime.mjs';
import { page, structured, mediaTiming } from '../apps/desktop/ai-acquisition.mjs';
import { verify } from '../apps/desktop/ai-retrieval.mjs';

const dir = await mkdtemp(path.resolve('.local/qualification/ai-checks-'));
console.log('Run', dir);
const file = (name) => path.join(dir, name);
execFileSync(path.join(installPath, 'Scripts/python.exe'), ['tests/ai-fixtures.py', dir], { windowsHide: true });
const profile = file('isolated-profile');
let clients = new Connections(profile);
let l = await clients.change({ client: 'Local', action: 'probe' });
if (!l.clients[2].models.length) l = await clients.change({ client: 'Local', action: 'start' });
const model = l.clients[2].models[0];
console.log('A16 Local', model);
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
    ].map(([from, to, dataType]) => ({ id: from, source: { nodeId: from }, target: { nodeId: to }, dataType })),
  },
};
const w = new Workspace(dir, 'test', async () => view, clients, { confirm: async () => true });
const act = (id, op, extra = {}) => w.handle({ id, op, ...extra });
const dev = (op, extra) => act('development', op, extra);
const study = (op, extra) => act('study', op, extra);
const ac = new AbortController();
const sig = ac.signal;
const add = (name) => w.acq.add('development', { kind: 'file', value: file(name) });
const search = (q, extra = {}) => w.r.search(w.s.active('rag'), q, extra, sig);
const samples = monitorEventLoopDelay({ resolution: 10 });
const start = Date.now();
const sync = () =>
  w.sync().then(() => {
    if (w.progress.size) console.log('Operation notices', [...w.progress]);
  });
try {
  w.notify = () => {};
  w.s.set('development', { depth: 'Custom', custom: { notes: true } });
  const srt = await add('notes.srt');
  await sync();
  const chat = await study('new');
  await study('chat', { chat, value: { mode: 'Evidence Only' } });
  await study('ask', { chat, question: 'Does the video show a red circle?' });
  assert.ok(!/red circle/i.test(w.turns(chat)[0].answer));
  console.log('A08 transcript only', w.turns(chat)[0].answer.slice(0, 200));
  const id = await add('scene.avi');
  await sync();
  const video = w.s.active('rag').items.find((x) => x.source === id);
  const frame = w.s.fragments(video.id).find((x) => x.address.includes('Frame 20'));
  assert.ok(frame?.data.preview);
  assert.match(frame.text, /red circle/i);
  const match = mediaTiming(w.s, w.s.active('rag').items);
  assert.match(match, /1 subtitle cues in range/);
  console.log('A08 alignment', match);
  await study('ask', { chat, question: 'Does the video show a red circle?' });
  assert.match(w.turns(chat).at(-1).answer, /red circle/i);
  await writeFile(file('event.jpg'), Buffer.from(frame.data.preview, 'base64'));
  console.log('A08', frame.address);
  if (!model) throw Error('Start local Qwen first');
  await study('chat', { chat, value: { provider: 'Local', model: model.id, mode: 'Grounded', window: 8192 } });
  const active = study('ask', {
    chat,
    question: 'Which equipment code appears in the transcript? Quote only its code and citation.',
  });
  samples.enable();
  for (const name of ['a.png', 'b.png', 'scan.pdf', 'table.docx', 'chart.pptx', 'tone.wav', 'box.glb', 'missing.gltf'])
    await add(name);
  const load = sync();
  const peaks = [];
  const timer = setInterval(() => {
    peaks.push({ ram: process.memoryUsage().rss, progress: [...w.progress.values()] });
  }, 240);
  await Promise.all([active, load]).finally(() => clearInterval(timer));
  samples.disable();
  const turn = w.turns(chat).at(-1);
  console.log(
    'A22',
    JSON.stringify({
      wall: Date.now() - start,
      delayP99Ms: samples.percentile(99) / 1e6,
      maxMs: samples.max / 1e6,
      firstMs: turn.first,
      elapsed: turn.elapsed,
      answer: turn.answer.slice(0, 220),
      peakNodeRSS: Math.max(...peaks.map((x) => x.ram)),
      progress: peaks[Math.floor(peaks.length / 2)],
      sqliteBytes: (await stat(path.join(w.s.root, 'registry.sqlite'))).size,
    })
  );
  const scope = w.s.active('rag');
  const blocks = (name) => w.s.fragments(scope.items.find((x) => x.title === name).id);
  for (const name of [
    'a.png',
    'b.png',
    'scan.pdf',
    'table.docx',
    'chart.pptx',
    'tone.wav',
    'box.glb',
    'missing.gltf',
  ]) {
    const fs = blocks(name);
    console.log('A07', name, fs.map((f) => f.address + ' ' + f.text.trim().slice(0, 85)).join(' / '));
    assert.ok(fs.length);
  }
  assert.ok(blocks('scan.pdf')[0].text.includes('ZX-418'));
  assert.ok(blocks('table.docx').some((f) => f.address.includes('Table 1')));
  assert.ok(blocks('chart.pptx').some((f) => f.text.includes('24.0')));
  assert.ok(
    structured('GraphData', { elements: [{ id: 'A', text: 'Orion' }], lines: [{ from: 'A', to: 'B', id: 'line' }] })[1]
      .data.relations.length
  );
  const tone = blocks('tone.wav')[0].data;
  assert.ok(Math.abs(tone.peakHz - 440) <= tone.resolution / 2);
  const geo = blocks('box.glb').at(-1).data;
  assert.deepEqual([geo.vertices, geo.triangles, geo.instancedTriangles], [8, 12, 24]);
  assert.ok(blocks('missing.gltf')[0].text.includes('Missing'));
  console.log('A09 validated independent references');
  const measured = await study('measure', {
    chat,
    artifact: scope.items.find((x) => x.title === 'tone.wav').id,
    options: { start: 1, end: 3, channel: 'left' },
  });
  assert.equal(measured.blocks[0].data.peakHz, 440);
  assert.equal(w.s.active('rag').rev, scope.rev);
  const q = await search('защита камеры от дождя и влаги');
  const x = await search('ZX-418');
  const v = await search('a red circle on a white background');
  for (const result of [q, x, v])
    console.log(
      'A10',
      result.hits.slice(0, 4).map((h) => [h.title, h.address, h.score.toFixed(2)])
    );
  assert.ok(q.hits.slice(0, 4).some((h) => h.title === 'table.docx' && h.text.includes('moisture')));
  assert.ok(x.hits.slice(0, 4).some((h) => h.text.includes('ZX-418')));
  assert.ok(v.hits.slice(0, 4).some((h) => ['a.png', 'scene.avi'].includes(h.title)));
  const graph = w.r.graph(scope).filter((e) => e.b === 'ZX-418');
  console.log(
    'A10 references',
    graph.map((e) => e.title)
  );
  assert.ok(new Set(graph.map((e) => e.title)).size >= 3);
  await study('edge', { chat, artifact: graph[0].artifact, edge: graph[0].id, reject: true });
  assert.ok(w.r.graph(scope).some((e) => e.state === 'rejected'));
  const card = await sense(file('a.png'), sig);
  console.log('A18 Sense', card.slice(-210));
  assert.ok(card.includes('320'));
  await study('chat', { chat, value: { selected: [video.id], verification: 'Verified' } });
  await study('ask', { chat, question: 'What frame rate is declared? Respond with a single value and citation.' });
  const review = w.turns(chat).at(-1);
  console.log('A18 Verified', review.answer, JSON.stringify(review.reviews).slice(0, 400));
  assert.equal(review.reviews.length, 1);
  assert.ok(verify('551 Hz [1]', blocks('tone.wav')).length);
  const cancelChat = await study('new');
  const until = study('ask', {
    chat: cancelChat,
    question: 'Describe in great detail each source and compare the documents.',
  }).catch((e) => e.message);
  await new Promise((r) => setTimeout(r, 400));
  await dev('revoke', { source: srt });
  console.log('A15 stopped', await until);
  assert.equal(w.turns(cancelChat).length, 0);
  assert.equal(w.turns(chat)[0].blocked, true);
  const agent = await act('agent', 'new');
  await act('agent', 'chat', { chat: agent, value: { command: true, provider: 'Local', window: 8192 } });
  await act('agent', 'ask', {
    chat: agent,
    question: 'Run node --version using your Forge command action. Report the actual output.',
  });
  const a = w.turns(agent).at(-1);
  console.log('A19 Agent standalone', a.answer.slice(0, 200), a.actions);
  assert.ok(a.actions.some((t) => t.state === 'completed' && t.action === 'command' && t.result.includes('exit')));
  view.space.links.push({
    id: 'rag-agent',
    source: { nodeId: 'rag' },
    target: { nodeId: 'agent' },
    dataType: 'ResearchContext',
  });
  await act('agent', 'chat', {
    chat: agent,
    value: { command: false, selected: [scope.items.find((x) => x.title === 'tone.wav').id] },
  });
  await act('agent', 'ask', { chat: agent, question: 'What is the measured peak frequency? Cite the evidence.' });
  const withRag = w.turns(agent).at(-1);
  console.log('A19 Agent with RAG', withRag.answer.slice(0, 120));
  assert.ok(withRag.answer.includes('440'));
  await act('agent', 'publish', { chat: agent, turn: withRag.id, port: 'report' });
  assert.equal(w.s.published('agent', 'report').version, 1);
  if (process.argv.includes('--mind')) {
    const reply = await clients.invoke(
      { provider: 'Local', model: model.id, verification: 'Mind' },
      'Report only the measurement.\nEVIDENCE\nPeak frequency measured as 440 Hz.',
      sig
    );
    console.log('A18 Mind', reply.slice(-350));
    assert.ok(reply.includes('440'));
  }
  if (process.argv.includes('--web')) {
    for (const url of ['https://example.org/', 'https://www.youtube.com/watch?v=jNQXAC9IVRw']) {
      try {
        const p = await page(url, sig);
        console.log('A02 A08 A19 web', url, p.blocks?.[0]?.text.slice(0, 120), p.warnings);
      } catch (e) {
        console.log('Web failed', url, e.message);
      }
    }
  }
} finally {
  await w.close();
  clients.close();
}
