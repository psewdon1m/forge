// Exit an isolated database writer without running its cleanup hooks on either side of commit.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { ResearchStore } from '../apps/desktop/ai-store.mjs';
import { AgentActions } from '../apps/desktop/ai-connectors.mjs';
import assert from 'node:assert/strict';
const dir = await mkdtemp(path.resolve('.local/qualification/ai-recovery-'));
const moduleUrl = new URL('../apps/desktop/ai-store.mjs', import.meta.url).href;
const script = [
  'import {ResearchStore} from ' + JSON.stringify(moduleUrl),
  'const s=new ResearchStore(process.argv[1]);',
  "const event=process.argv[2],node='development';",
  'const {rev}=s.reserve(node,event,{});',
  "if(event==='during')s.refreshFindings=()=>process.exit(39);",
  "s.commit(node,rev,'v'+rev,{items:[{source:'local',id:'v'+rev}]},true);",
  'process.exit(40);',
].join('\n');
for (const [event, wanted] of [
  ['initial', 1],
  ['during', 1],
  ['after', 3],
]) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, dir, event], { windowsHide: true });
  assert.equal(child.status, event === 'during' ? 39 : 40, String(child.stderr));
  const s = new ResearchStore(dir);
  assert.equal(s.active('development').rev, wanted);
  assert.equal(s.active('development').items[0].id, 'v' + wanted);
  const pending = s.all('SELECT event,rev FROM outbox WHERE delivered=0');
  assert.equal(pending.length, event === 'during' ? 0 : 1);
  if (pending.length) assert.equal(pending[0].rev, wanted);
  if (event !== 'initial') {
    assert.equal(s.get('SELECT state FROM revisions WHERE rev=2').state, 'failed');
    assert.equal(s.get("SELECT count(*) n FROM outbox WHERE event='during'").n, 0);
  }
  if (event !== 'during') {
    assert.equal(s.run('UPDATE outbox SET delivered=1 WHERE delivered=0').changes, 1);
    assert.equal(s.run('UPDATE outbox SET delivered=1 WHERE delivered=0').changes, 0);
  } else {
    // The previous event had already been delivered when the second write started.
  }
  console.log('A04', event, 'active', wanted, 'pending', pending.length);
  s.close();
}
if (process.argv.includes('--web')) {
  const auth = [];
  const tools = new AgentActions(
    dir,
    { provider: 'Local', web: true },
    {},
    async (message, url) => {
      auth.push(url);
      return url === 'https://example.org/';
    },
    new AbortController().signal
  );
  const value = await tools.request({ action: 'web', url: 'https://example.org/' });
  assert.match(value, /Example Domain/);
  await assert.rejects(tools.request({ action: 'web', url: 'https://example.net/' }));
  assert.deepEqual(
    tools.log.map((x) => x.state),
    ['completed', 'blocked']
  );
  tools.close();
  console.log('A19 actual AgentActions web approved and declined OK');
}
