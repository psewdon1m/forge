import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron } from '@playwright/test';
import { PrivacyWork } from '../apps/desktop/privacy-work.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'privacy-work-crash-'));
const profile = path.join(slot ? path.dirname(installation) : run, 'Profile');
const launch = () => _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
  env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profile,
  } });

let app;
const live = await new PrivacyWork(profile).create();
await writeFile(path.join(live.directory, 'live.txt'), 'other live owner');
try {
  app = await launch();
  await app.firstWindow();
  const staged = await app.evaluate(async () => {
    const path = process.getBuiltinModule('node:path');
    const fs = process.getBuiltinModule('node:fs').promises;
    const { randomUUID } = process.getBuiltinModule('node:crypto');
    const base = process.env.FORGE_PRIVATE_WORK_ROOT;
    const lease = path.join(base, `work-${randomUUID()}`);
    const payload = path.join(lease, 'payload');
    await fs.mkdir(lease);
    await fs.writeFile(path.join(lease, '.owner.json'), JSON.stringify({ version: 1, pid: process.pid }));
    await fs.mkdir(payload);
    for (const name of ['source.snapshot', 'timeline.jsonl', 'report.json', 'approved.pdf']) {
      await fs.writeFile(path.join(payload, name), `synthetic-private-canary-${name}`);
    }
    return { base, lease, payload, pid: process.pid };
  });
  assert.notEqual(staged.pid, process.pid);
  assert.equal(staged.base, path.join(profile, 'privacy-work-v1'));
  assert.equal((await readdir(staged.payload)).length, 4);
  const quit = app.waitForEvent('close', { timeout: 15_000 });
  assert(process.kill(staged.pid, 'SIGKILL'));
  await quit;
  app = undefined;
  assert.equal((await readdir(staged.payload)).length, 4);

  app = await launch();
  await app.firstWindow();
  await assert.rejects(readdir(staged.lease), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(live.directory, 'live.txt'), 'utf8'), 'other live owner');
  assert.deepEqual(await readdir(staged.base), [path.basename(path.dirname(live.directory))]);
  console.log(`${slot ? 'Installed' : 'Development'} Electron hard-exit and restart recovered four private fixtures and preserved the live owner. Evidence directory: ${run}`);
} finally {
  await app?.close();
  await live.close();
}
