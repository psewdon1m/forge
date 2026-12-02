import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { metadataRuntime } from '../apps/desktop/metadata-runtime.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'forge-runtime-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const events = [];
  const runtime = metadataRuntime(root, '0.1.0', event => events.push(event));
  await mkdir(runtime.directory, { recursive: true });
  const manifest = path.join(root, 'bin', 'metadata-runtime.json');
  const descriptor = JSON.stringify({
    schemaVersion: 1, version: '0.1.0', commitSha: '0'.repeat(40), sha256: '0'.repeat(64), bytes: 100,
  });
  return { runtime, manifest, descriptor, events };
}

test('Metadata runtime distinguishes a base install from a matching installed component', async t => {
  const base = await fixture(t);
  await base.runtime.ensure();
  assert.deepEqual(base.runtime.status(), { state: 'notIncluded' });
  assert.deepEqual(base.events, []);
  const installed = await fixture(t);
  await writeFile(installed.manifest, installed.descriptor);
  await writeFile(path.join(installed.runtime.directory, '.forge-runtime.json'), installed.descriptor);
  await installed.runtime.ensure();
  assert.deepEqual(installed.runtime.status(), { state: 'ready' });
  assert.deepEqual(installed.events, []);
});

test('Metadata runtime coalesces installation attempts and reports retryable failures without raw errors', async t => {
  const { runtime, manifest, descriptor, events } = await fixture(t);
  await writeFile(manifest, '{}');
  await assert.rejects(runtime.ensure());
  assert.deepEqual(runtime.status(), { state: 'unavailable' });
  assert.equal(events[0].errorCode, 'METADATA_RUNTIME_DESCRIPTOR');

  await writeFile(manifest, descriptor);
  const request = Promise.withResolvers();
  const response = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    request.resolve();
    return response.promise;
  });
  const attempt = runtime.ensure();
  assert.equal(runtime.ensure(), attempt);
  await Promise.race([request.promise, attempt]);
  assert.deepEqual(runtime.status(), { state: 'preparing' });
  response.resolve(new Response(null, { status: 503 }));
  await assert.rejects(attempt);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(runtime.status(), { state: 'unavailable' });
  assert.deepEqual(events.map(event => event.errorCode), ['METADATA_RUNTIME_DESCRIPTOR', 'METADATA_RUNTIME_DOWNLOAD']);
  assert(events.every(event => event.duration >= 0 && Object.keys(event).length === 2));

  await writeFile(path.join(runtime.directory, '.forge-runtime.json'), descriptor);
  await runtime.ensure();
  assert.deepEqual(runtime.status(), { state: 'ready' });
});
