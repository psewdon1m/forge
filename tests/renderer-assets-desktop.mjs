import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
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
const application = slot ? path.join(slot, 'resources', 'app') : root;
const dist = slot ? path.join(application, 'dist')
  : path.join(run, 'renderer in a deliberately long directory with spaces '.repeat(2).trimEnd(), 'dist');
if (!slot) await cp(path.join(root, 'dist'), dist, { recursive: true });
const assets = (await readdir(path.join(dist, 'assets'))).filter(name => name.endsWith('.js')).sort((a, b) => b.length - a.length);
const longAsset = path.join(dist, 'assets', assets[0]);
if (!slot || process.env.FORGE_TEST_REQUIRE_LONG_RENDERER === '1') {
  assert(longAsset.length >= 260, `${longAsset.length}: expected a renderer JavaScript file beyond the file URL boundary`);
}
const documentPreload = path.join(application, 'apps', 'desktop', 'workflow-pdf-preload.cjs');
const trayPreload = path.join(application, 'apps', 'desktop', 'tray-menu-preload.cjs');
if (slot && process.env.FORGE_TEST_REQUIRE_LONG_RENDERER === '1') {
  assert(documentPreload.length >= 260, `${documentPreload.length}: expected a preload beyond the Windows path boundary`);
  assert(trayPreload.length >= 260, `${trayPreload.length}: expected a tray preload beyond the Windows path boundary`);
}
const source = path.join(run, 'private-document.fixture');
await writeFile(source, Buffer.from([0x31, 0x37, 0x39, 0x41]), { flag: 'wx' });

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

  const bridges = await app.evaluate(async ({ BrowserWindow }, fixture) => {
    const path = process.getBuiltinModule('path');
    const { createRequire } = process.getBuiltinModule('module');
    const require = createRequire(path.join(fixture.application, 'package.json'));
    const { withDocumentRenderer } = require('./apps/desktop/document-renderer.mjs');
    const range = await withDocumentRenderer(fixture.dist, 'workflow-pdf.html', fixture.source,
      ({ evaluate }) => evaluate('window.workflowPdfSource.read(1, 3).then(bytes => Array.from(bytes))'),
      { label: 'Private document qualification' });
    const { createTrayMenu } = require('./apps/desktop/tray-menu.mjs');
    const trayMenu = createTrayMenu({ entryUrl: fixture.trayUrl });
    try {
      await trayMenu.showAtTray();
      const menu = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === fixture.trayUrl);
      const tray = await menu?.webContents.executeJavaScript('typeof window.forgeTray?.choose === "function"');
      return { range, tray };
    } finally { trayMenu.destroy(); }
  }, { application, dist, source, trayUrl: rendererPage('tray-menu.html') });
  assert.deepEqual(bridges, { range: [0x37, 0x39], tray: true });

  const foreign = await app.evaluate(async ({ BrowserWindow }, fixture) => {
    const window = new BrowserWindow({ show: false, webPreferences: {
      preload: process.getBuiltinModule('path').toNamespacedPath(fixture.preload),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    } });
    try {
      await window.loadURL(fixture.url);
      return await window.webContents.executeJavaScript('window.forge.project.drafts()');
    } finally { window.destroy(); }
  }, { url: rendererPage('index.html'), preload: path.join(application, 'apps', 'desktop', 'preload.cjs') });
  assert.equal(foreign.error?.code, 'FORBIDDEN');
  console.log(JSON.stringify({ outcome: 'PASS', installed: Boolean(slot), assetPathLength: longAsset.length, root: run,
    documentPreloadPathLength: documentPreload.length, trayPreloadPathLength: trayPreload.length,
    privateDocumentBridge: true, trayBridge: true,
    rendererOrigin: loaded.origin, independentWindowDenied: true }));
} finally {
  await app.close();
}
