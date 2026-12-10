import assert from 'node:assert/strict';
import test from 'node:test';
import { PrivacyWorkQueue } from '../apps/desktop/privacy-work-queue.mjs';

test('the privacy queue serializes a project and admits two distinct projects', async () => {
  const queue = new PrivacyWorkQueue();
  const firstController = new AbortController();
  const releaseFirst = await queue.acquire('first', { signal: firstController.signal });
  const releaseSecond = await queue.acquire('second');
  const started = [];
  const sameProject = queue.acquire('first').then(release => { started.push('first'); return release; });
  const otherProject = queue.acquire('third').then(release => { started.push('third'); return release; });
  firstController.abort();
  await Promise.resolve();
  assert.deepEqual(started, []);
  releaseSecond();
  const releaseThird = await otherProject;
  assert.deepEqual(started, ['third']);
  releaseFirst();
  const releaseNext = await sameProject;
  assert.deepEqual(started, ['third', 'first']);
  releaseFirst();
  const releaseLast = queue.acquire('first').then(release => { started.push('last'); return release; });
  await Promise.resolve();
  assert.deepEqual(started, ['third', 'first']);
  releaseNext();
  (await releaseLast)();
  releaseThird();
});

test('interactive privacy requests take priority and cancelling a wait skips the task', async () => {
  const queue = new PrivacyWorkQueue();
  const active = await queue.acquire('project');
  const started = [];
  const background = queue.acquire('project', { background: true }).then(release => { started.push('background'); return release; });
  const canceled = new AbortController();
  const cancellation = assert.rejects(queue.acquire('project', { signal: canceled.signal }), { name: 'AbortError' });
  const foreground = queue.acquire('project').then(release => { started.push('foreground'); return release; });
  canceled.abort();
  await cancellation;
  active();
  const releaseForeground = await foreground;
  assert.deepEqual(started, ['foreground']);
  releaseForeground();
  (await background)();
  assert.deepEqual(started, ['foreground', 'background']);
});

test('queue capacity is bounded and aborted waits release capacity', async () => {
  const queue = new PrivacyWorkQueue();
  const active = await queue.acquire('project');
  const entries = Array.from({ length: 16 }, () => {
    const controller = new AbortController();
    const stopped = assert.rejects(queue.acquire('project', { signal: controller.signal }), { name: 'AbortError' });
    return { controller, stopped };
  });
  await assert.rejects(queue.acquire('project'), { code: 'PRIVACY_QUEUE_FULL' });
  (await queue.acquire('another-project'))();
  for (const item of entries) item.controller.abort();
  await Promise.all(entries.map(item => item.stopped));
  const next = queue.acquire('project');
  active();
  (await next)();
});
