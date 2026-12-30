import { Connections } from '../apps/desktop/ai-connectors.mjs';
import { Workspace } from '../apps/desktop/ai-workspace.mjs';
import { OfflineTools } from '../apps/desktop/ai-runtime.mjs';
import { mkdtemp, mkdir, cp } from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Socket } from 'node:net';
const parent = await mkdtemp(path.resolve('.local/qualification/shared-'));
const dir = (name) => path.join(parent, name);
const connect = Socket.prototype.connect;
const remote = [];
Socket.prototype.connect = function (...args) {
  const [opts] = Array.isArray(args[0]) ? args[0] : args;
  const host = opts?.host ?? (typeof args[1] === 'string' ? args[1] : undefined);
  if (host && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    remote.push(host);
    throw Error('This test blocks external TCP');
  }
  return connect.apply(this, args);
};
const meter = new OfflineTools();
const c = new Connections(dir('profile'));
const nodes = ['development', 'rag', 'study'].map((id) => ({ id, content: { typeId: 'forge.' + id } }));
const links = [
  ['development', 'rag', 'EvidenceData'],
  ['rag', 'study', 'ResearchContext'],
].map(([from, to, dataType]) => ({ id: from, source: { nodeId: from }, target: { nodeId: to }, dataType }));
const projects = [];
const open = async (name) => {
  await mkdir(dir(name), { recursive: true });
  const w = new Workspace(dir(name), name, async () => ({ space: { nodes, links } }), c, {
    stats: (groups) => meter.submit({ op: 'metrics', groups }),
  });
  w.notify = () => {};
  projects.push(w);
  return w;
};
try {
  const client = (await c.change({ client: 'Local', action: 'start' })).clients[2];
  assert.ok(c.engine?.pid, client.status);
  const a = await open('A'),
    b = await open('B');
  const chats = [];
  for (const w of [a, b]) {
    await w.acq.add('development', { kind: 'text', value: 'The reference frequency is 440 Hz.' });
    await w.sync();
    chats.push(w.createChat('study', 'Offline', { model: client.models[0].id, provider: 'Local', reserve: 256 }));
  }
  const sample = await Promise.all([a.usage(), b.usage()]);
  assert.equal(sample.filter((x) => x.Atomic).length, 1);
  const invoke = (w, chat) =>
    w.handle({
      id: 'study',
      op: 'ask',
      chat,
      question: 'What is the frequency? Report only the number, unit and citation.',
    });
  const both = Promise.all([invoke(a, chats[0]), invoke(b, chats[1])]);
  await new Promise((r) => setTimeout(r, 100));
  const states = projects.flatMap((w) => w.compute.state().tasks);
  assert.ok(states.some((x) => x.reason === 'Waiting for model slot'));
  await both;
  for (const [i, w] of projects.entries()) assert.match(w.turns(chats[i])[0].answer, /440/);
  console.log(
    'A21 two local workspaces, single Atomic engine counted once, queued second call, two valid answers',
    sample[0].Atomic
  );
  await a.close();
  assert.ok((await b.usage()).Atomic);
  await b.close();
  await cp(dir('A'), dir('copy'), { recursive: true });
  const copy = await open('copy');
  const ref = copy.turns(chats[0])[0].hits[0];
  const evidence = await copy.handle({ id: 'study', op: 'preview', chat: chats[0], artifact: ref.artifact });
  assert.match(evidence.blocks[0].text, /440/);
  await invoke(copy, chats[0]);
  assert.match(copy.turns(chats[0])[1].answer, /440/);
  assert.deepEqual(remote, []);
  console.log(
    'A23 project copy, chat, evidence, local search and Qwen continued, external TCP attempts from Node',
    remote.length
  );
} finally {
  for (const w of projects) await w.close();
  meter.close();
  c.close();
  Socket.prototype.connect = connect;
}
