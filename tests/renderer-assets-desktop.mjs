import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import electron from 'electron';
import { _electron, expect } from '@playwright/test';
import { rendererOrigin, rendererPage } from '../apps/desktop/renderer-assets.mjs';

const root = path.resolve(import.meta.dirname, '..');
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const qualification = path.join(root, '.local', 'qualification');
await mkdir(qualification, { recursive: true });
const run = await mkdtemp(path.join(qualification, 'renderer-assets-'));
const dist = slot ? path.join(slot, 'resources', 'app', 'dist')
  : path.join(run, 'renderer in a deliberately long directory with spaces '.repeat(2).trimEnd(), 'dist');
if (!slot) await cp(path.join(root, 'dist'), dist, { recursive: true });
const assets = (await readdir(path.join(dist, 'assets'))).filter(name => name.endsWith('.js')).sort((a, b) => b.length - a.length);
const longAsset = path.join(dist, 'assets', assets[0]);
if (!slot || process.env.FORGE_TEST_REQUIRE_LONG_RENDERER === '1') {
  assert(longAsset.length >= 260, `${longAsset.length}: expected a renderer JavaScript file beyond the file URL boundary`);
}

const app = await _electron.launch({ executablePath: slot ? path.join(slot, 'Forge.exe') : electron, args: slot ? [] : [root],
  env: slot ? { ...process.env, FORGE_INSTALLATION_ROOT: installation } : {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'), FORGE_DEV_RENDERER_DIR: dist,
  } });
try {
  const page = await app.firstWindow();
  await expect(page.getByRole('button', { name: 'File', exact: true })).toBeVisible();
  const assetUrl = `${rendererOrigin}/assets/${assets[0]}?qualification=long-path`;
  const [response, loaded] = await Promise.all([page.waitForResponse(assetUrl), page.evaluate(async url => {
    await new Promise((resolve, reject) => {
      const script = document.createElement('link');
      script.rel = 'modulepreload';
      script.href = url;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Could not load the installed renderer script'));
      document.head.append(script);
    });
    const drafts = await window.forge.project.drafts();
    return { origin: location.origin, draftsOk: drafts.ok };
  }, assetUrl)]);
  assert.deepEqual(loaded, { origin: rendererOrigin, draftsOk: true });
  assert.equal(response.status(), 200);
  assert.equal(response.headers()['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(Number(response.headers()['content-length']), (await readFile(longAsset)).length);

  const foreign = await app.evaluate(async ({ BrowserWindow }, fixture) => {
    const window = new BrowserWindow({ show: false, webPreferences: {
      preload: fixture.preload, sandbox: true, contextIsolation: true, nodeIntegration: false,
    } });
    try {
      await window.loadURL(fixture.url);
      return await window.webContents.executeJavaScript('window.forge.project.drafts()');
    } finally { window.destroy(); }
  }, { url: rendererPage('index.html'), preload: path.join(slot ? path.join(slot, 'resources', 'app') : root, 'apps', 'desktop', 'preload.cjs') });
  assert.equal(foreign.error?.code, 'FORBIDDEN');
  console.log(JSON.stringify({ outcome: 'PASS', installed: Boolean(slot), assetPathLength: longAsset.length, root: run,
    rendererOrigin: loaded.origin, independentWindowDenied: true }));
} finally {
  await app.close();
}
