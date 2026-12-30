// Explicit subscription smoke test. Only synthetic data is used.
import { Connections } from '../apps/desktop/ai-connectors.mjs';
import { Workspace } from '../apps/desktop/ai-workspace.mjs';
import { mkdtemp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = await mkdtemp(path.resolve('.local/qualification/accounts-'));
const profile = path.join(root, 'profile');
const view = { space: { nodes: [{ id: 'agent', content: { typeId: 'forge.agent' } }], links: [] } };
for (const provider of ['Codex', 'Antigravity', 'Local']) {
  let conn = new Connections(profile);
  try {
    const info = (await conn.change({ client: provider, action: 'probe' })).clients.find((x) => x.id === provider);
    const model = info.models[0].id;
    const name = provider + '-one',
      second = provider + '-two';
    console.log('Checking', provider, model, info.models.length);
    let thread;
    for (const project of [name, second, name]) {
      const dir = path.join(root, project);
      await mkdir(dir, { recursive: true });
      const w = new Workspace(dir, project, async () => view, conn, { confirm: async () => false });
      try {
        const resume = project === name && !!thread;
        const chat = resume ? thread : w.createChat('agent', 'Conformance', { provider, model, reserve: 256 });
        if (project === name) thread = chat;
        const value = resume ? 'ALPHA' : project === name ? 'ALPHA' : 'BRAVO';
        const question = resume
          ? 'Repeat only the test code from the previous user message. Do not invoke tools.'
          : 'Text output conformance. Test code ' + value + '. Repeat only that word. Do not invoke any tools.';
        const output = await w.handle({ id: 'agent', chat, op: 'ask', question });
        const saved = w.turns(chat).at(-1);
        console.log(project, resume ? 'continued' : 'new', saved.answer.slice(0, 90), saved.first, saved.elapsed);
        assert.equal(saved.id, output);
        assert.ok(saved.answer.includes(value));
      } finally {
        await w.close();
      }
      conn.close();
      conn = new Connections(profile);
    }
    const c = new AbortController();
    const pending = conn.invoke({ provider, model }, 'Return the text TEST exactly 40 times.', c.signal);
    setTimeout(() => c.abort(), 300);
    await assert.rejects(pending);
    console.log(provider, 'cancelled');
    await conn.change({ client: provider, action: 'disable' });
    await assert.rejects(conn.invoke({ provider, model }, 'TEST', new AbortController().signal));
    console.log(provider, 'disconnect confirmed');
  } catch (e) {
    console.log(provider, 'FAILED', e.message);
  } finally {
    conn.close();
  }
}
