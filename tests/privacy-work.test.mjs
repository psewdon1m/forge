import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { PrivacyWork } from '../apps/desktop/privacy-work.mjs';

test('private work recovery keeps live, unknown and redirected entries and resumes a claimed lease', async () => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'privacy-work-test-'));
  let child;
  let stopped;
  try {
    const profile = path.join(sandbox, 'profile');
    const work = new PrivacyWork(profile);
    const base = await work.start();
    const program = new URL('../apps/desktop/privacy-work.mjs', import.meta.url).href;
    child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { writeFile } from 'node:fs/promises';
      import path from 'node:path';
      import { PrivacyWork } from ${JSON.stringify(program)};
      const work = new PrivacyWork(process.argv[1]);
      const leases = await Promise.all([work.create(), work.create()]);
      for (const lease of leases) await writeFile(path.join(lease.directory, 'source.snapshot'), 'test-private-content');
      console.log(JSON.stringify(leases.map(lease => lease.directory)));
      setInterval(() => {}, 1000);
    `, profile], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    stopped = once(child, 'exit');
    const lines = createInterface({ input: child.stdout });
    const [payload, fromClaim] = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(20_000) }).then(([line]) => JSON.parse(line)),
      stopped.then(() => { throw new Error('Private work fixture exited before staging'); }),
    ]);
    lines.close();
    await work.start();
    assert.equal(await readFile(path.join(payload, 'source.snapshot'), 'utf8'), 'test-private-content');
    const claimed = path.join(base, `reap-${randomUUID()}`);
    await rename(path.dirname(fromClaim), claimed);
    const unknown = path.join(base, `work-${randomUUID()}`);
    await mkdir(unknown);
    await writeFile(path.join(unknown, '.owner.json'), '{incomplete');
    const outside = path.join(sandbox, 'another-workspace');
    await mkdir(outside);
    await writeFile(path.join(outside, 'sentinel'), 'outside');
    await writeFile(path.join(outside, '.owner.json'), JSON.stringify({ version: 1, pid: child.pid }));
    const redirect = path.join(base, `work-${randomUUID()}`);
    await symlink(outside, redirect, process.platform === 'win32' ? 'junction' : 'dir');
    await symlink(outside, path.join(payload, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
    await writeFile(path.join(base, 'unrelated'), 'keep');

    assert(child.kill('SIGKILL'));
    await stopped;
    await work.start();
    assert.deepEqual((await readdir(base)).sort(), [path.basename(unknown), path.basename(redirect), 'unrelated'].sort());
    assert.equal(await readFile(path.join(outside, 'sentinel'), 'utf8'), 'outside');
    assert.equal(await readFile(path.join(unknown, '.owner.json'), 'utf8'), '{incomplete');

    const normal = await work.create();
    await writeFile(path.join(normal.directory, 'report.json'), '{}');
    await normal.close();
    await normal.close();
    await assert.rejects(readdir(normal.directory), { code: 'ENOENT' });

    const redirectedProfile = path.join(sandbox, 'redirected-profile');
    await mkdir(redirectedProfile);
    await symlink(outside, path.join(redirectedProfile, 'privacy-work-v1'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(new PrivacyWork(redirectedProfile).create(), { code: 'PRIVACY_WORK_UNAVAILABLE' });
  } finally {
    if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await stopped?.catch(() => {});
    const target = await realpath(sandbox);
    assert.equal(path.dirname(target), await realpath(tmpdir()));
    await rm(target, { recursive: true, force: true });
  }
});
