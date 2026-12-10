import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { rendererAssetResponse, rendererOrigin, rendererPage } from '../apps/desktop/renderer-assets.mjs';

test('renderer resources have fixed routes and media types under the build directory', async () => {
  const temp = await realpath(tmpdir());
  const sandbox = await mkdtemp(path.join(temp, 'forge-renderer-test-'));
  const dist = path.join(sandbox, 'dist');
  const assets = path.join(dist, 'assets');
  try {
    await mkdir(assets, { recursive: true });
    await writeFile(path.join(dist, 'index.html'), '<html></html>');
    await writeFile(path.join(assets, 'main-test.js'), 'export const value = 2;');
    await writeFile(path.join(assets, 'test.wasm'), Buffer.from([0, 97, 115, 109]));
    await writeFile(path.join(dist, 'outside.html'), 'unlisted page');
    const request = (url, { method = 'GET' } = {}) => rendererAssetResponse(dist, { url, method });
    const page = await request(rendererPage('index.html', { fixture: '500' }));
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(page.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(await page.text(), '<html></html>');
    assert.throws(() => rendererPage('outside.html'), /Unknown Forge renderer page/);

    const source = `${rendererOrigin}/assets/main-test.js`;
    const script = await request(source);
    assert.equal(script.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(await script.text(), 'export const value = 2;');
    const head = await request(source, { method: 'HEAD' });
    assert.equal(head.headers.get('content-length'), '23');
    assert.equal(await head.text(), '');
    const wasm = await request(`${rendererOrigin}/assets/test.wasm`);
    assert.equal(wasm.headers.get('content-type'), 'application/wasm');
    assert.deepEqual(Buffer.from(await wasm.arrayBuffer()), Buffer.from([0, 97, 115, 109]));
    assert.equal((await request(source, { method: 'POST' })).status, 405);
    for (const route of ['forge-app://other/index.html', 'forge-app://renderer:8080/index.html',
      'forge-app://user@renderer/index.html', `${rendererOrigin}/outside.html`,
      `${rendererOrigin}/assets/sub/main-test.js`, `${rendererOrigin}/assets/missing.js`,
      `${rendererOrigin}/assets/name%2fmain-test.js`]) {
      const rejected = await request(route);
      assert.equal(rejected.status, 404, route);
      assert.equal(await rejected.text(), '');
    }

    const outside = path.join(sandbox, 'other-files');
    await rename(assets, outside);
    await symlink(outside, assets, process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal((await request(source)).status, 404);
  } finally {
    const target = await realpath(sandbox);
    assert.equal(path.dirname(target), temp);
    await rm(target, { recursive: true, force: true });
  }
});
