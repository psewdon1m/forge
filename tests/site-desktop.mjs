import { chromeCommand } from './chrome-command.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { createConnection, createServer as reservePort } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import executablePath from 'electron';
import { _electron, expect } from '@playwright/test';
import { stageXray } from '../scripts/stage-xray.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'site-ui-'));
const savedDownload = path.join(run, 'lighting.txt');
const xray = !process.argv.includes('--link-inspection-only') && process.platform === 'win32' && process.arch === 'x64' ? path.join(await stageXray(), 'xray.exe') : undefined;
const proxies = [];
let firstProxy;
let secondProxy;
async function fixtureVlessProxy(clientAddress, target = server.address().port) {
  const temporary = reservePort();
  temporary.listen(0, '127.0.0.1');
  await once(temporary, 'listening');
  const { port } = temporary.address();
  await new Promise(resolve => temporary.close(resolve));
  const proxyId = randomUUID();
  const access = path.join(run, 'vless-' + proxyId + '.log');
  const proxyServer = spawn(xray, ['run', '-config=stdin:', '-format=json'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  proxies.push({ process: proxyServer, id: proxyId });
  proxyServer.stdin.end(JSON.stringify({
    log: { access, loglevel: 'info' },
    inbounds: [{ listen: '127.0.0.1', port, protocol: 'vless', settings: { clients: [{ id: proxyId }], decryption: 'none' } }],
    outbounds: [{ protocol: 'freedom', sendThrough: clientAddress, settings: { finalRules: [
      { action: 'allow', network: 'tcp', port: target, ip: ['127.0.0.1/32'] },
      { action: 'block', blockDelay: '0' },
    ] } }],
  }));
  await expect.poll(() => new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const result = value => { socket.destroy(); resolve(value); };
    socket.once('connect', () => result(true));
    socket.once('error', () => result(false));
  })).toBe(true);
  return { process: proxyServer, access, port,
    link: 'vless://' + proxyId + '@127.0.0.1:' + port + '?type=tcp&encryption=none&security=none' };
}
async function resolvedProxy(app) {
  return app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    const guest = main.contentView.children.find(child => child.webContents && child.webContents !== main.webContents && child.getVisible());
    return guest?.webContents.session.resolveProxy(guest.webContents.getURL()) ?? 'No guest';
  });
}
const resolvedDefaultProxy = (app, address) => app.evaluate(({ session }, url) => session.defaultSession.resolveProxy(url), address);

async function connectProxy(page, link) {
  const panel = button(page, 'VLESS proxy');
  if (await panel.getAttribute('aria-expanded') !== 'true') await panel.click();
  await page.getByLabel('VLESS link').fill(link);
  await button(page, 'Connect').click();
}

const clientAddress = app => native(app, 'document.querySelector("#client-address")?.textContent ?? null');

async function stopFixtureClient(app, route) {
  const address = route.match(/^SOCKS5 (127\.0\.0\.1:\d+)$/)?.[1];
  assert(address, 'The active Web must have its own local SOCKS listener');
  const sockets = execFileSync('netstat.exe', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  const rows = sockets.split(/\r?\n/).map(line => line.trim().split(/\s+/));
  const pid = Number(rows.find(([protocol, local, remote]) => protocol === 'TCP' && local === address && remote === '0.0.0.0:0')?.at(-1));
  assert(Number.isSafeInteger(pid) && pid > 0, 'The fixture listener must have a process ID');
  const lookup = `Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' | Select-Object ParentProcessId,ExecutablePath | ConvertTo-Json -Compress`;
  const owner = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lookup], {
    encoding: 'utf8', windowsHide: true, timeout: 25_000,
  }));
  assert.equal(owner.ParentProcessId, await app.evaluate(() => process.pid));
  assert.equal(path.relative(xray, owner.ExecutablePath), '');
  process.kill(pid);
}

function probeSiteSession(app, storagePath, address) {
  return app.evaluate(async ({ BrowserWindow }, { storagePath, address }) => {
    const main = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    const guest = main.contentView.children.find(child => child.webContents?.session.storagePath === storagePath);
    if (!guest) throw new Error('The test Web browser is absent.');
    try {
      const response = await guest.webContents.session.fetch(address, { signal: AbortSignal.timeout(5000) });
      return { source: response.headers.get('X-Fixture-Client'), prefetch: response.headers.get('X-DNS-Prefetch-Control') };
    } catch {
      return null;
    }
  }, { storagePath, address });
}
const archive = path.join(run, 'Lighting.zip');
const useLongProfile = process.argv.includes('--long-profile');
const profileName = useLongProfile
  ? 'Profile'.padEnd(174 - run.length - 1, 'p')
  : 'Profile';
const profileDirectory = path.join(run, profileName);
await mkdir(profileDirectory);
const chromeScreenshot = path.join(run, 'site-chrome.png');
const pageScreenshot = path.join(run, 'site-page.png');
const keyPath = path.join(run, 'fixture-key.pem');
const certPath = path.join(run, 'fixture-cert.pem');
const openssl = process.env.FORGE_TEST_OPENSSL ?? 'C:/Program Files/Git/usr/bin/openssl.exe';
execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
  '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
  '-keyout', keyPath, '-out', certPath], { windowsHide: true, stdio: 'ignore' });
const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
await Promise.all([unlink(keyPath), unlink(certPath)]);
const fingerprint = new X509Certificate(cert).fingerprint256;
const lighting = 'Fixture light settings.\n';
let requestCount = 0;
let cacheControl;
const routes = new Map();
const server = createServer({ key, cert }, async (request, response) => {
  const route = new URL(request.url, 'https://127.0.0.1').pathname;
  routes.set(route, (routes.get(route) ?? 0) + 1);
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Fixture-Client', request.socket.remoteAddress);
  response.setHeader('X-DNS-Prefetch-Control', 'on');
  if (route === '/sign-in') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Set-Cookie': 'lighting_session=signed-in; HttpOnly; Secure; SameSite=Lax; Path=/',
    });
    return response.end('<!doctype html><title>Lighting sign-in</title><h1>Signed in through the window</h1>');
  }
  if (route === '/download' || route === '/oversize' || route === '/chunked') {
    response.setHeader('Content-Disposition', 'attachment; filename="lighting.txt"');
    response.setHeader('Content-Type', 'text/plain');
    if (route === '/oversize') {
      const length = 33 * 1024 * 1024;
      response.setHeader('Content-Length', String(length));
      return response.end(Buffer.alloc(length, 65));
    }
    else if (route === '/chunked') response.setHeader('Transfer-Encoding', 'chunked');
    else response.setHeader('Content-Length', String(Buffer.byteLength(lighting)));
    return response.end(lighting);
  }
  if (route === '/thumbnail-page') {
    response.setHeader('Content-Type', 'text/html');
    return response.end('<!doctype html><title>Quick preview</title><meta property="og:image" content="/thumbnail.png"><script src="/unused-preview-script"></script>');
  }
  if (route === '/thumbnail.png') {
    response.setHeader('Content-Type', 'image/png');
    return response.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jTioAAAAASUVORK5CYII=', 'base64'));
  }
  if (route === '/inspection-qr') {
    response.setHeader('Content-Type', 'text/html');
    const qr = await readFile(path.join(root, 'tests/fixtures/link-qr.png'));
    return response.end('<img src="data:image/png;base64,' + qr.toString('base64') + '"><script>' +
      'setTimeout(() => { const input = document.createElement("input"); input.autocomplete = "one-time-code";' +
      'document.body.append(input); setTimeout(() => input.remove(), 100); }, 1400);</script>');
  }
  if (route === '/inspection') {
    response.setHeader('Content-Type', 'text/html');
    return response.end('<title>PayPal</title><form action="https://example.org/sign-in"><input type="password"></form>' +
      '<p>Run this command to verify</p><img src="/pixel?token=synthetic-private-value"><a download href="/download">Download</a>');
  }
  if (route === '/inspection-redirect' || route === '/inspection-warning') {
    response.writeHead(302, { Location: route === '/inspection-redirect' ? '/inspection' : '/needs-review?token=secret' });
    return response.end();
  }
  if (route === '/redirect') {
    response.writeHead(302, { Location: 'http://127.0.0.1:' + server.address().port + '/unsafe' });
    return response.end();
  }
  if (route === '/expired') {
    response.writeHead(401, { 'Content-Type': 'text/html' });
    return response.end('<h1>Session expired</h1>');
  }
  if (route === '/unsafe') throw new Error('The HTTP redirect must never reach the fixture');
  requestCount++;
  cacheControl = request.headers['cache-control'];
  const account = request.headers.cookie?.includes('lighting_session=signed-in') ? 'Signed in' : 'Guest';
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end('<!doctype html><title>Studio lighting</title><h1>Studio lighting</h1><p id="account">' + account +
    '</p><span id="client-address">' + request.socket.remoteAddress + '</span> ' +
    '<a href="/reference">Reference page</a> <a target="_blank" href="/sign-in">Sign in separately</a> ' +
    '<a href="/download">Download lighting notes</a> <a href="/oversize">Large file</a> ' +
    '<a href="/chunked">Unknown-length file</a> <a href="/redirect">Insecure redirect</a>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'https://127.0.0.1:' + server.address().port;
const button = (page, name) => page.getByRole('button', { name, exact: true });
const invoke = (page, name, data) => page.evaluate(([name, data]) => window.forge.project[name](data), [name, data]);
function value(reply) {
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  return reply.value;
}
const view = page => invoke(page, 'view').then(value);

async function launch() {
  const app = await _electron.launch({
    executablePath, args: [root],
    env: {
      ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: profileDirectory,
      FORGE_FIXTURE_ORIGIN: origin, FORGE_FIXTURE_CERTIFICATE_FINGERPRINT: fingerprint,
    },
  });
  await app.evaluate(({ dialog }, paths) => {
    globalThis.forgeSiteDestination = paths.savedDownload;
    globalThis.forgeSiteBrowse = paths.parent;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [globalThis.forgeSiteBrowse] });
    dialog.showSaveDialog = async () => globalThis.forgeSiteDestination
      ? ({ canceled: false, filePath: globalThis.forgeSiteDestination })
      : ({ canceled: true });
  }, { parent: run, savedDownload });
  (await app.firstWindow()).setDefaultTimeout(8_000);
  return app;
}

function native(app, expression, userGesture = false) {
  return app.evaluate(async ({ BrowserWindow }, { expression, userGesture }) => {
    const window = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    const browser = window.contentView.children.find(child => child.webContents && child.webContents !== window.webContents && child.getVisible());
    return browser?.webContents.executeJavaScript(expression, userGesture) ?? null;
  }, { expression, userGesture });
}

const account = app => native(app, 'document.querySelector("#account")?.textContent ?? null');
const siteStorage = app => app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
  const browser = window.contentView.children.find(child => child.webContents && child.webContents !== window.webContents && child.getVisible());
  return browser.webContents.session.storagePath;
});

async function clickLink(app, href) {
  const selector = JSON.stringify('a[href="' + href + '"]');
  await native(app, 'document.querySelector(' + selector + ').click()', true);
}

async function go(page, address) {
  await page.getByRole('textbox', { name: 'HTTPS address' }).fill(address);
  await button(page, 'Open address').click();
}

async function siteWheel(app, side, deltaY) {
  await app.evaluate(async ({ BrowserWindow }, { side, deltaY }) => {
    const window = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    const guest = window.contentView.children.find(child => child.webContents && child.webContents !== window.webContents && child.getVisible()).webContents;
    guest.focus();
    const driver = guest.debugger;
    const key = { key: 'Alt', code: 'Alt' + side, location: side === 'Left' ? 1 : 2, windowsVirtualKeyCode: 18 };
    driver.attach('1.3');
    try {
      await driver.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'rawKeyDown', modifiers: 1 });
      await driver.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 70, y: 70, deltaX: 0, deltaY, modifiers: 1 });
    } finally {
      if (!guest.isDestroyed() && driver.isAttached()) {
        await driver.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyUp' }).catch(() => {});
        if (driver.isAttached()) driver.detach();
      }
    }
  }, { side, deltaY });
}

async function openExisting(page, id) {
  await button(page, 'Fit all').click();
  await page.locator('.react-flow__node[data-id="' + id + '"]').dblclick();
  await expect(page.getByRole('textbox', { name: 'HTTPS address' })).toBeEnabled();
}

async function checkQuickSite(app, page) {
  const canvas = page.getByLabel('Space canvas', { exact: true });
  const pageUrl = origin + '/quick-site';
  await canvas.press('Control+n');
  const search = page.getByRole('dialog', { name: 'Web search' });
  const query = search.getByRole('combobox', { name: 'Search query' });
  await expect(query).toBeFocused();
  await query.fill(pageUrl);
  await query.press('Enter');
  await expect(search).toHaveCount(0);
  await expect(canvas).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'HTTPS address' })).toHaveValue(pageUrl);
  await expect.poll(() => account(app)).toBe('Guest');
  const created = (await view(page)).space.nodes.filter(node => node.content.typeId === 'forge.site' &&
    JSON.parse(node.content.payload).url === pageUrl);
  assert.equal(created.length, 1);
  assert.equal(JSON.parse(created[0].content.payload).anonymous, true);
  await button(page, 'Back').click();
  await expect(canvas).toBeVisible();
  await expect(canvas.locator('.react-flow__node[data-id="' + created[0].id + '"]')).toBeFocused();
}

async function capture(app, page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const captures = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    const browser = window.contentView.children.find(child => child.webContents && child.webContents !== window.webContents && child.getVisible());
    const results = await Promise.all([window.webContents, browser.webContents].map(contents =>
      contents.capturePage(undefined, { stayHidden: true, stayAwake: true })));
    if (results.some(image => image.isEmpty())) throw new Error('Web capture is empty');
    return results.map(image => image.toPNG().toString('base64'));
  });
  await Promise.all([chromeScreenshot, pageScreenshot].map((file, index) => writeFile(file, Buffer.from(captures[index], 'base64'))));
}

async function checkSourceProxy(app, page, projectId) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).showInactive());
  const sourceUrl = origin + '/source-kill-switch';
  await chromeCommand(page, 'New node', 'Sources');
  const sources = (await view(page)).space.nodes.find(node => node.content.typeId === 'forge.sources');
  await button(page, 'Fit all').click();
  await page.locator('.react-flow__node[data-id="' + sources.id + '"]').dblclick();
  const address = page.getByRole('textbox', { name: 'Link address' });
  await address.focus();
  await expect(address).toHaveCSS('outline-style', 'none');
  await address.fill(sourceUrl);
  await button(page, 'Add link').click();
  const saved = page.locator('.source-card').filter({ hasText: sourceUrl });
  await expect(saved).toBeVisible();
  assert.equal(value(await invoke(page, 'sourceGateStatus', { projectId, nodeId: sources.id })), 'off');
  try { await expect(saved.locator('img')).toBeVisible({ timeout: 12_000 }); }
  catch (error) {
    const diagnostic = await invoke(page, 'sourcePreview', { projectId, nodeId: sources.id, url: sourceUrl });
    console.error('Sources fixture preview:', diagnostic.ok ? Boolean(diagnostic.value) : diagnostic.error, routes.get('/source-kill-switch'));
    throw error;
  }
  const initialHits = routes.get('/source-kill-switch');
  assert.match(value(await invoke(page, 'sourcePreview', { projectId, nodeId: sources.id, url: sourceUrl })).image,
    /^data:image\/jpeg/);
  assert.equal(routes.get('/source-kill-switch'), initialHits);
  await saved.click();
  const sourceProxy = await fixtureVlessProxy('127.0.0.4');
  await connectProxy(page, sourceProxy.link);
  await expect.poll(() => clientAddress(app)).toBe('127.0.0.4');
  await stopFixtureClient(app, await resolvedProxy(app));
  await expect(page.getByRole('alert').filter({ hasText: 'Xray stopped. Web access is blocked.' })).toBeVisible();
  await go(page, origin + '/must-not-load-after-source-xray-exit');
  assert.equal(routes.get('/must-not-load-after-source-xray-exit'), undefined);
  const proxyExit = once(sourceProxy.process, 'exit');
  sourceProxy.process.kill();
  await proxyExit;
  const hits = routes.get('/source-kill-switch');
  await button(page, 'Back to links').click();
  const preview = value(await invoke(page, 'sourcePreview', { projectId, nodeId: sources.id, url: sourceUrl }));
  assert.equal(preview, null);
  await saved.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Web access is blocked' })).toBeVisible();
  assert.equal(routes.get('/source-kill-switch'), hits);
  await button(page, 'VLESS proxy').click();
  await button(page, 'Disconnect').click();
  await expect.poll(() => clientAddress(app)).toBe('127.0.0.1');
  await expect.poll(async () => value(await invoke(page, 'logsPage', { before: null, query: 'component:Web' })).rows
    .filter(row => row.details?.nodeId === sources.id).map(row => row.summary)).toEqual(expect.arrayContaining([
    'Connect Sources VLESS proxy', 'Disconnect Sources VLESS proxy',
  ]));
}

async function checkSourceGate(app, page) {
  await button(page, 'Back to links').click();
  await button(page, 'Back').click();
  await chromeCommand(page, 'New node', 'Web');
  const web = (await view(page)).space.nodes.find(node => node.content.typeId === 'forge.site');
  await openExisting(page, web.id);
  const linkedUrl = origin + '/nested-vless';
  await go(page, linkedUrl);
  await expect.poll(() => clientAddress(app)).toBe('127.0.0.1');

  const exit = await fixtureVlessProxy('127.0.0.5');
  await connectProxy(page, exit.link);
  await expect.poll(() => clientAddress(app)).toBe('127.0.0.5');
  await button(page, 'Back').click();

  const { revision, space } = await view(page);
  const source = space.nodes.find(node => node.content.typeId === 'forge.sources');
  value(await invoke(page, 'apply', { projectId: space.projectId, baseRevision: revision, operationId: randomUUID(),
    change: { kind: 'connect', id: randomUUID(), source: { nodeId: web.id, portId: 'url' }, target: { nodeId: source.id, portId: 'links' } },
  }));
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await button(page, 'Fit all').click();
  await page.locator('.react-flow__node[data-id="' + source.id + '"]').dblclick();

  await page.getByLabel('Link address').fill(origin + '/thumbnail-page');
  await button(page, 'Add link').click();
  const fast = page.locator('.source-card').filter({ hasText: origin + '/thumbnail-page' });
  await expect(fast.locator('img')).toHaveAttribute('src', /^data:image\/png/);
  assert.equal(routes.get('/unused-preview-script'), undefined);
  const first = await fixtureVlessProxy('127.0.0.6', exit.port);
  await button(page, 'Sources VLESS proxy').click();
  await page.getByLabel('Sources VLESS link').fill(first.link);
  await button(page, 'Connect').click();
  await expect(page.getByText('VLESS required for Sources')).toBeVisible();
  const linked = page.locator('.source-card').filter({ hasText: linkedUrl });
  await linked.click();
  await expect.poll(() => clientAddress(app)).toBe('127.0.0.5');
  await expect.poll(async () => readFile(first.access, 'utf8').catch(() => '')).toContain('127.0.0.1:' + exit.port);
  const firstStopped = once(first.process, 'exit');
  first.process.kill();
  await firstStopped;
  await go(page, origin + '/must-not-bypass-source-gate');
  await expect(page.getByRole('alert').filter({ hasText: /VLESS route could not load|Web access is blocked/ })).toBeVisible();
  assert.equal(routes.get('/must-not-bypass-source-gate'), undefined);
  await button(page, 'Back to links').click();
  const blocked = value(await invoke(page, 'sourcePreview', { projectId: space.projectId, sourceId: source.id, nodeId: web.id, url: linkedUrl }));
  assert.equal(blocked, null);
  await button(page, 'Disconnect').click();
  await expect(page.getByText('VLESS required for Sources')).toHaveCount(0);
  await linked.click();
  await expect.poll(() => clientAddress(app)).toBe('127.0.0.5');
}

let app;
let firstId;
let firstPlainId;
let secondId;
let projectId;
async function checkLinkInspection(page) {
  const projectId = (await view(page)).space.projectId;
  const hosts = value(await invoke(page, 'saveBlockedHosts', 'example.org'));
  assert.equal(hosts, 'example.org');
  assert.equal(value(await invoke(page, 'checkLink', { projectId, address: 'https://example.org/' })).level, 'red');
  assert.equal(value(await invoke(page, 'saveBlockedHosts', '')), '');
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const create = async name => {
    const count = (await view(page)).space.nodes.length;
    await chromeCommand(page, 'New node', name);
    await expect.poll(async () => (await view(page)).space.nodes.length).toBe(count + 1);
    const id = (await view(page)).space.nodes.at(-1).id;
    await expect(card(id)).toBeAttached();
    return id;
  };
  const open = async id => {
    await button(page, 'Fit all').click();
    await card(id).press('Enter');
  };
  const back = () => button(page, 'Back').click();
  const before = () => [...routes.entries()];
  async function checkAddress(field, level) {
    const colors = { green: 'rgb(23, 106, 64)', yellow: 'rgb(134, 89, 0)', red: 'rgb(163, 34, 34)' };
    await expect(field).toHaveAttribute('data-level', level);
    await expect(field).toHaveCSS('color', colors[level]);
    assert.ok(!(await field.evaluate(input => getComputedStyle(input).boxShadow)).includes(colors[level]));
  }
  for (const name of ['Web', 'Cinema']) {
    const id = await create(name);
    await open(id);
    const baseline = before();
    const field = page.getByRole('textbox', { name: 'HTTPS address' });
    await go(page, origin + '/needs-review?token=secret');
    await expect(button(page, 'Open once')).toBeVisible();
    await checkAddress(field, 'yellow');
    await page.waitForTimeout(300);
    assert.deepEqual(before(), baseline);
    await go(page, origin + '/needs-review?token=another');
    await expect(button(page, 'Open once')).toBeVisible();
    await button(page, 'Cancel').click();
    await go(page, origin.replace('https:', 'http:') + '/unsafe');
    await expect(page.getByText(/Only absolute HTTPS addresses/)).toBeVisible();
    await checkAddress(field, 'red');
    await field.fill(origin + '/edited');
    await expect(field).not.toHaveAttribute('data-level');
    assert.deepEqual(before(), baseline);
    await go(page, origin + '/inspection-warning');
    await expect(button(page, 'Open once')).toBeVisible();
    assert.equal(routes.get('/needs-review'), undefined);
    await button(page, 'Cancel').click();
    await go(page, origin + '/');
    await checkAddress(field, 'green');
    await back();
  }
  console.log('Verified browser preflight and redirects');
  const sources = await create('Sources');
  await open(sources);
  const address = page.getByLabel('Link address', { exact: true });
  const baseline = before();
  await address.fill(origin.replace('https:', 'http:') + '/unsafe');
  await button(page, 'Add link').click();
  await checkAddress(address, 'red');
  await address.fill(origin + '/needs-review?token=secret');
  await button(page, 'Add link').click();
  await expect(button(page, 'Open once')).toBeVisible();
  await checkAddress(address, 'yellow');
  assert.deepEqual(before(), baseline);
  await button(page, 'Cancel').click();
  for (const path of ['/inspection-redirect', '/inspection-warning']) {
    await address.fill(origin + path);
    await button(page, 'Add link').click();
    await expect(page.locator('.source-card').filter({ hasText: path })).toBeVisible();
  }
  await address.fill(origin + '/inspection-redirect');
  await button(page, 'Add link').click();
  await checkAddress(address, 'green');
  await address.fill('');
  await expect(address).not.toHaveAttribute('data-level');
  await back();
  console.log('Verified Sources preflight');
  const manual = await create('Link Inspection');
  await open(manual);
  await expect(page.locator('.link-inspection')).toBeVisible();
  const field = page.getByRole('textbox', { name: 'Link address' });
  const local = async () => JSON.parse((await view(page)).space.nodes.find(node => node.id === manual).content.payload);
  const offline = before();
  await field.fill(origin + '/manual#first');
  await expect.poll(async () => (await local()).rows?.[0]?.detail?.fragment).toBe(true);
  const firstContext = (await local()).context;
  await field.fill(origin + '/manual#second');
  await expect.poll(async () => (await local()).context).not.toBe(firstContext);
  const secondContext = (await local()).context;
  await field.fill(origin + '/manual#first');
  await expect.poll(async () => (await local()).context).not.toBe(secondContext);
  assert.notEqual((await local()).context, firstContext);
  await page.getByLabel('Expected host').fill('example.org');
  await expect.poll(async () => (await local()).rows[0].detail.expected).toBe('example.org');
  await expect(button(page, 'Check address')).toHaveCount(0);
  await expect(field).toHaveAttribute('data-help', /locally/);
  const oldPolicy = (await local()).context;
  value(await invoke(page, 'saveBlockedHosts', '127.0.0.1'));
  await expect.poll(async () => (await local()).rows[0].level).toBe('red');
  assert.notEqual((await local()).context, oldPolicy);
  await expect(button(page, 'Inspect page')).toBeDisabled();
  value(await invoke(page, 'saveBlockedHosts', ''));
  await expect.poll(async () => (await local()).rows[0].level).toBe('yellow');
  await expect(page.locator('.link-inspection input').first()).toHaveCSS('border-radius', '0px');
  await expect(page.locator('.link-inspection .metadata-inspector')).toHaveCSS('scrollbar-width', 'none');
  assert.deepEqual(before(), offline);
  const denied = await invoke(page, 'inspectPage', { projectId, targetId: manual, context: firstContext,
    index: 0, sourceRevision: (await local()).sourceRevision, address: origin + '/manual#first', runId: randomUUID() });
  assert.equal(denied.error.code, 'consent_required');
  await field.fill(origin + '/inspection-qr');
  await expect.poll(async () => (await local()).context).not.toBe(firstContext);
  await expect.poll(async () => (await local()).rows[0].detail.fragment).toBe(false);
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await button(page, 'Inspect page').click();
  await expect(page.getByRole('progressbar', { name: 'Inspection progress' })).toHaveCount(0, { timeout: 30000 });
  await expect.poll(async () => (await local()).rows[0].detail.page?.snapshots.length).toBe(3);
  assert((await local()).rows[0].detail.findings.some(finding => finding.code === 'late_change'));
  assert((await local()).rows[0].detail.mismatch.includes('final'));
  await button(page, 'Page').click();
  await button(page, 'Read QR locally').click();
  await expect.poll(async () => (await local()).rows[0].detail.qr?.count).toBe(1);
  assert.equal((await local()).rows[0].detail.qr.sameObject, false);
  assert.equal((await local()).rows[0].detail.qr.hosts[0], 'example.org');
  assert.equal(routes.get('/inspection-qr'), 1);
  await field.fill('');
  await expect.poll(async () => (await local()).rows.length).toBe(0);
  await back();
  console.log('Verified automatic manual inspection, context changes, clearing and no network');
  const inspection = await create('Link Inspection');
  const dataset = await create('Dataset');
  const connect = async (source, port, target, input) => value(await invoke(page, 'apply', {
    projectId, operationId: randomUUID(), baseRevision: (await view(page)).revision, change: { kind: 'connect',
      id: randomUUID(), source: { nodeId: source, portId: port }, target: { nodeId: target, portId: input } },
  }));
  await connect(sources, 'links', inspection, 'links');
  await connect(inspection, 'report', dataset, 'data');
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await open(inspection);
  await expect(page.getByRole('navigation', { name: 'Links' })).toBeVisible();
  console.log('Reading links');
  assert.equal(routes.get('/needs-review'), undefined);
  const count = routes.get('/inspection-redirect');
  await app.evaluate(({ dialog }) => {
    globalThis.inspectionApprovals = [];
    dialog.showMessageBox = async (_, options) => {
      assertInspectionTitle(options);
      return { response: globalThis.inspectionApprovals.shift() ?? 0 };
    };
    function assertInspectionTitle(options) {
      if (options.title !== 'Link Inspection') throw new Error('Unexpected dialog');
    }
  });
  await button(page, 'Inspect selected (2)').click();
  await expect(page.getByRole('alert')).toContainText('not approved');
  assert.equal(routes.get('/inspection-redirect'), count);
  await app.evaluate(() => globalThis.inspectionApprovals.push(1, 1));
  await button(page, 'Inspect selected (2)').click();
  await expect(page.getByRole('progressbar', { name: 'Inspection progress' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Inspection progress' })).toHaveCount(0, { timeout: 30000 });
  await button(page, 'Findings').click();
  await expect(page.getByText(/password form targets/)).toBeVisible();
  await expect(page.getByText(/run a command/)).toBeVisible();
  await button(page, 'Redirects').click();
  await expect(page.locator('.link-events')).toContainText('Redirect');
  assert.equal(routes.get('/pixel'), undefined);
  assert.equal(routes.get('/needs-review'), undefined);
  const report = async () => JSON.parse((await view(page)).space.nodes.find(node => node.id === inspection).content.payload);
  await expect.poll(async () => (await report()).rows?.[0]?.level).toBe('red');
  const output = await report();
  assert.equal(output.rows.length, 2);
  assert.equal(output.rows[1].coverage, 'Incomplete');
  assert.doesNotMatch(JSON.stringify(output), /token|secret|\/inspection|synthetic-private-value|data:image/);
  const book = value(await invoke(page, 'datasetWorkbook', { projectId, nodeId: dataset })).workbook;
  const sheet = book.sheets.find(sheet => sheet.name === 'Link Inspection');
  assert.equal(sheet.rows.length, 2);
  assert.deepEqual(sheet.columns.map(column => column.name), ['Link #', 'Host', 'Level', 'Findings', 'Coverage · UTC ms']);
  assert.deepEqual(sheet.rows.map(row => row.cells), output.rows.map((row, i) =>
    [String(i + 1), row.host, row.level, row.findings.join(', '), row.coverage + ' · ' + row.checked]));
  assert(book.sheets.some(item => item.name === 'Inspection network'));
  assert(book.sheets.some(item => item.name === 'Inspection findings'));
  assert.doesNotMatch(JSON.stringify(book), /token|secret|\/inspection|synthetic-private-value|data:image/);
  await back();
  await open(inspection);
  await button(page, 'Network').click();
  await expect(page.locator('.link-events')).toContainText('blocked_pre_send');
  assert.doesNotMatch(JSON.stringify(sheet), /token|secret|\/inspection|synthetic-private-value|data:image/);
  const events = value(await invoke(page, 'logsPage', { before: null, query: 'component:link inspection' })).rows;
  assert(events.some(row => row.summary === 'Inspect page in an isolated session'));
  assert(events.some(row => row.details?.operation === 'inspectLinkLocal'));
  assert(events.some(row => row.details?.operation === 'inspectLinkPage' && row.outcome === 'canceled'));
  assert(events.some(row => row.details?.operation === 'clearLinkReport'));
  const qrEvent = events.find(row => row.details?.operation === 'inspectLinkQr');
  assert(qrEvent && qrEvent.details.nodeId === manual);
  const directory = path.join(run, 'Studio lighting reference', '.history');
  const records = await Promise.all((await readdir(directory)).filter(file => file.includes('_link-inspection-'))
    .map(file => readFile(path.join(directory, file), 'utf8')));
  assert(records.some(record => record.includes(qrEvent.correlationId) && record.includes('Read QR code locally')));
  assert(records.some(record => record.includes('Automatic') && record.includes('Check links locally')));
  assert.doesNotMatch(records.join(''), /127\.0\.0\.1|example\.org|synthetic-private-value|\/inspection|#first|secret|data:image/);
  assert(events.some(row => row.summary === 'Save blocked hosts'));
  assert(events.some(row => row.summary === 'Cancel navigation' && row.outcome === 'canceled'));
  assert.doesNotMatch(JSON.stringify(events), /example\.org|secret|synthetic-private-value/);
  const protectedLink = await invoke(page, 'sourceGateSet', { projectId, nodeId: sources, link: 'vless://invalid' });
  assert(protectedLink.value === 'error' || !protectedLink.ok);
  const hits = routes.get('/inspection-redirect');
  const input = value(await invoke(page, 'linkInspection', { projectId, targetId: inspection }));
  await app.evaluate(() => globalThis.inspectionApprovals.push(1));
  const failed = value(await invoke(page, 'inspectPage', { projectId, targetId: inspection, index: 0, context: input.context,
    address: origin + '/inspection-redirect', sourceRevision: output.sourceRevision, runId: randomUUID() }));
  assert.equal(failed.row.coverage, 'Incomplete');
  assert.equal(routes.get('/inspection-redirect'), hits);
  console.log('PASS: Web, Cinema and Sources preflight, redirect blocking, isolated page inspection, Dataset, logs and proxy failure.');
}

async function runQualification() {
  app = await launch();
  let page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await page.getByLabel('Project name').fill('Studio lighting reference');
  await button(page, 'Create project').click();
  if (process.argv.includes('--link-inspection-only')) {
    // At this height Web is on a later page of the node menu.
    await page.setViewportSize({ width: 1024, height: 600 });
    await checkLinkInspection(page);
    return;
  }
  if (process.argv.includes('--sources-only')) {
    await checkSourceProxy(app, page, (await view(page)).space.projectId);
    await checkSourceGate(app, page);
    console.log('Sources metadata previews, per-link VLESS, two-hop gate, fail-closed and explicit disconnect passed.');
    return;
  }
  await chromeCommand(page, 'New node', 'Web');
  ({ space: { projectId, nodes: [{ id: firstId, content: { plainId: firstPlainId } }] } } = await view(page));
  assert.equal(await account(app), null);
  await page.locator('.react-flow__node[data-id="' + firstId + '"]').dblclick();
  await go(page, origin + '/?source=fixture#dev-only');
  await expect.poll(() => account(app)).toBe('Guest');
  assert.deepEqual(await native(app, '({require: typeof require, process: typeof process, bridge: typeof window.forge})'),
    { require: 'undefined', process: 'undefined', bridge: 'undefined' });
  await siteWheel(app, 'Right', 120);
  await siteWheel(app, 'Left', -120);
  await expect.poll(() => account(app)).toBe('Guest');
  await siteWheel(app, 'Left', 120);
  await expect(page.getByLabel('Space canvas', { exact: true })).toBeVisible();
  await expect.poll(() => account(app)).toBeNull();
  await openExisting(page, firstId);
  await go(page, origin + '/?source=fixture#dev-only');
  await expect.poll(() => account(app)).toBe('Guest');

  await clickLink(app, '/reference');
  const address = page.getByRole('textbox', { name: 'HTTPS address' });
  await expect(address).toHaveValue(origin + '/reference');
  await button(page, 'Previous page').click();
  await expect(address).toHaveValue(origin + '/?source=fixture#dev-only');
  await button(page, 'Next page').click();
  await expect(address).toHaveValue(origin + '/reference');
  const beforeReload = requestCount;
  await address.press('Control+r');
  await expect.poll(() => requestCount).toBeGreaterThan(beforeReload);
  const beforeLocalizedReload = requestCount;
  await address.dispatchEvent('keydown', { key: 'г', code: 'KeyR', ctrlKey: true, bubbles: true });
  await expect.poll(() => requestCount).toBeGreaterThan(beforeLocalizedReload);
  const beforeHardReload = requestCount;
  await address.press('Control+Shift+r');
  await expect.poll(() => requestCount).toBeGreaterThan(beforeHardReload);
  await expect.poll(() => cacheControl).toContain('no-cache');
  await expect.poll(async () => (await page.evaluate(() => window.forge.project.logsPage({
    before: null, query: 'component:Web',
  }))).value?.rows.map(row => row.summary)).toContain('Request hard reload in Web');
  await go(page, 'http://127.0.0.1/');
  await expect(page.getByRole('alert').filter({ hasText: 'Only HTTPS pages' })).toBeVisible();
  await go(page, origin + '/expired');
  await expect(page.getByRole('alert').filter({ hasText: 'requires sign-in' })).toBeVisible();
  await go(page, origin + '/?source=fixture#dev-only');
  await expect.poll(() => account(app)).toBe('Guest');
  await clickLink(app, '/redirect');
  await expect(page.getByRole('alert').filter({ hasText: 'Only HTTPS pages' })).toBeVisible();

  await button(page, 'Cancel').click();
  await go(page, origin + '/?source=fixture#dev-only');
  await expect.poll(() => account(app)).toBe('Guest');
  await clickLink(app, '/sign-in');
  await expect(page.getByText('Open a sign-in window for')).toContainText(origin);
  await button(page, 'Open sign-in window').click();
  await expect.poll(() => app.evaluate(async ({ BrowserWindow }) => {
    const popup = BrowserWindow.getAllWindows().find(window => window.getParentWindow());
    return popup?.webContents.executeJavaScript('document.querySelector("h1")?.textContent') ?? null;
  })).toBe('Signed in through the window');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getParentWindow()).close());
  await expect(page.getByText(/Sign-in window closed/)).toBeVisible();
  await button(page, 'Reload').click();
  await expect.poll(() => account(app)).toBe('Signed in');

  for (const href of ['/oversize', '/chunked']) {
    await clickLink(app, href);
    await expect(page.getByRole('alert').filter({ hasText: 'known length of 1 byte to 32 MiB' })).toBeVisible();
  }
  await app.evaluate(() => { globalThis.forgeSiteDestination = null; });
  await clickLink(app, '/download');
  await button(page, 'Save download').click();
  await expect(page.getByText(/Web download canceled/)).toBeVisible();
  await assert.rejects(stat(savedDownload), { code: 'ENOENT' });
  await app.evaluate((_electron, file) => { globalThis.forgeSiteDestination = file; }, savedDownload);
  await clickLink(app, '/download');
  await expect(page.getByText('lighting.txt', { exact: true })).toBeVisible();
  await assert.rejects(stat(savedDownload), { code: 'ENOENT' });
  await button(page, 'Save download').click();
  await expect(page.getByText(/Web download saved/)).toBeVisible();
  assert.equal(await readFile(savedDownload, 'utf8'), lighting);
  if (process.platform === 'win32') assert.match(await readFile(savedDownload + ':Zone.Identifier', 'utf8'), /ZoneId=3/);
  await clickLink(app, '/download');
  await button(page, 'Save download').click();
  await expect(page.getByRole('alert').filter({ hasText: 'A file already exists' })).toBeVisible();
  assert.equal(await readFile(savedDownload, 'utf8'), lighting);
  await button(page, 'Dismiss download status').click();
  await expect(page.getByRole('alert').filter({ hasText: 'A file already exists' })).toHaveCount(0);

  const beforeConsent = routes.get('/reference');
  await go(page, origin + '/reference?token=synthetic-do-not-store#private');
  await expect(button(page, 'Open once')).toBeVisible();
  assert.equal(routes.get('/reference'), beforeConsent);
  await button(page, 'Open once').click();
  await expect(address).toHaveValue(origin + '/reference?token=synthetic-do-not-store#private');
  await expect(button(page, 'Capture current page')).toHaveCount(0);
  const siteData = async () => JSON.parse((await view(page)).space.nodes.find(node => node.id === firstId).content.payload);
  await expect.poll(siteData).toEqual({ reference: null, url: origin + '/reference' });
  assert.doesNotMatch(JSON.stringify(await siteData()), /token|private|lighting_session/);
  await expect(page.getByText('Page loaded.', { exact: true })).toBeVisible();
  const foreground = () => app.evaluate(({ BrowserWindow, ImageView }) => {
    const views = BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).contentView.children;
    const guestIndex = views.findIndex(view => view.webContents?.getURL().includes('/reference?'));
    return views.slice(guestIndex + 1).filter(view => view instanceof ImageView).map(view => view.getBounds());
  });
  await app.evaluate(({ ImageView }) => {
    const setImage = ImageView.prototype.setImage;
    ImageView.prototype.setImage = function(image) {
      const bytes = image.toBitmap();
      globalThis.forgeForegroundColorSeen ||= bytes.includes(Buffer.from([51, 34, 17, 255]));
      return setImage.call(this, image);
    };
  });
  const tooltipColor = await page.addStyleTag({ content: '.control-help, .operation-notice { background: #112233 !important; }' });
  const proxyButton = button(page, 'VLESS proxy');
  await proxyButton.hover();
  await expect(page.getByRole('tooltip')).toBeVisible({ timeout: 5000 });
  await expect.poll(async () => (await foreground()).length).toBe(1);
  await expect.poll(() => app.evaluate(() => globalThis.forgeForegroundColorSeen)).toBe(true);
  await page.getByText('Page loaded.', { exact: true }).hover();
  await expect.poll(async () => (await foreground()).length).toBe(0);
  await page.evaluate(() => {
    const notice = document.createElement('div');
    notice.className = 'operation-notice';
    notice.id = 'foreground-test-notice';
    notice.textContent = 'Visible above the native Web pane';
    Object.assign(notice.style, { position: 'fixed', top: '200px', right: '35px', zIndex: '50' });
    document.querySelector('.operation-notices').append(notice);
  });
  await expect.poll(async () => (await foreground()).length).toBe(1);
  await page.evaluate(() => document.getElementById('foreground-test-notice').remove());
  await expect.poll(async () => (await foreground()).length).toBe(0);
  await tooltipColor.evaluate(element => element.remove());
  const firstStore = await siteStorage(app);
  await button(page, 'Mute Web').click();
  await expect(button(page, 'Unmute Web')).toBeVisible();
  await button(page, 'Unmute Web').click();
  await expect(button(page, 'Mute Web')).toBeVisible();

  await go(page, origin + '/autoplay');
  await expect.poll(() => native(app, 'location.pathname')).toBe('/autoplay');
  const autoStarted = await native(app, `(async () => {
    document.body.style.margin = 0;
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 180;
    const context = canvas.getContext('2d');
    let hue = 0;
    function frame() {
      context.fillStyle = 'hsl(' + hue++ * 11 + ' 100% 50%)';
      context.fillRect(0, 0, 320, 180);
      requestAnimationFrame(frame);
    }
    frame();
    const video = document.createElement('video');
    video.id = 'live';
    video.autoplay = true;
    video.muted = true;
    video.style.width = '100vw';
    video.srcObject = canvas.captureStream(24);
    document.body.replaceChildren(video);
    try { await video.play(); } catch {}
    return !video.paused;
  })()`);
  assert.equal(autoStarted, false);
  await expect.poll(() => native(app, 'document.querySelector("#live")?.paused')).toBe(true);
  await native(app, 'document.querySelector("#live").play()', true);
  const viewId = await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(item => !item.getParentWindow());
    return main.contentView.children.find(child => child.webContents && child.webContents !== main.webContents && child.getVisible()).webContents.id;
  });
  assert.equal(await app.evaluate(({ webContents }, id) => webContents.fromId(id).isAudioMuted(), viewId), false);
  await capture(app, page);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).showInactive());
  await button(page, 'Back').click();
  await expect.poll(() => account(app)).toBe(null);
  const card = page.locator('.react-flow__node[data-id="' + firstId + '"]');
  const live = card.locator('.site-card-preview img');
  await expect(live).toBeVisible();
  const firstFrame = await live.getAttribute('src');
  await expect(live).not.toHaveAttribute('src', firstFrame);
  assert.ok(await app.evaluate(({ webContents }, id) => webContents.fromId(id).isAudioMuted(), viewId));
  await expect(card.getByRole('button', { name: /(?:Play|Pause) Web video/ })).toHaveCount(0);
  await openExisting(page, firstId);
  await expect.poll(() => native(app, 'document.querySelector("#live")?.currentTime ?? 0')).toBeGreaterThan(0);
  await expect.poll(() => native(app, 'document.querySelector("#live")?.paused')).toBe(false);
  await expect(button(page, 'Mute Web')).toBeVisible();
  await button(page, 'Mute Web').click();
  await button(page, 'Reload').click();
  await expect.poll(() => account(app)).toBe('Signed in');
  const defaultRoute = await resolvedDefaultProxy(app, origin);
  let firstRoute;
  if (xray) {
    firstProxy = await fixtureVlessProxy('127.0.0.2');
    const beforeProxy = requestCount;
    await connectProxy(page, firstProxy.link);
    await expect(button(page, 'VLESS proxy')).toHaveAttribute('data-connected', 'true');
    await expect.poll(() => resolvedProxy(app)).toMatch(/^SOCKS5 127\.0\.0\.1:/);
    firstRoute = await resolvedProxy(app);
    await expect.poll(() => requestCount).toBeGreaterThan(beforeProxy);
    await expect.poll(async () => readFile(firstProxy.access, 'utf8').catch(() => ''))
      .toContain('accepted tcp:127.0.0.1:' + server.address().port);
    await expect.poll(() => account(app)).toBe('Signed in');
    await expect.poll(() => clientAddress(app)).toBe('127.0.0.2');
  }
  await button(page, 'Back').click();
  await expect(card.locator('.card-output-label')).toHaveText('URL');
  await chromeCommand(page, 'New node', 'Web');
  secondId = (await view(page)).space.nodes.find(node => node.id !== firstId).id;
  await page.locator('.react-flow__node[data-id="' + secondId + '"]').dblclick();
  await go(page, origin + '/');
  await expect.poll(() => account(app)).toBe('Guest');
  if (xray) {
    assert.equal(await resolvedProxy(app), defaultRoute);
    assert.equal(await clientAddress(app), '127.0.0.1');
    secondProxy = await fixtureVlessProxy('127.0.0.3');
    await connectProxy(page, secondProxy.link);
    await expect(button(page, 'VLESS proxy')).toHaveAttribute('data-connected', 'true');
    await expect.poll(() => clientAddress(app)).toBe('127.0.0.3');
    const secondRoute = await resolvedProxy(app);
    assert.match(secondRoute, /^SOCKS5 127\.0\.0\.1:/);
    assert.notEqual(secondRoute, firstRoute);
    assert.equal(await resolvedDefaultProxy(app, origin), defaultRoute);
    assert.deepEqual(await probeSiteSession(app, firstStore, origin + '/probe-first'), { source: '127.0.0.2', prefetch: 'off' });
    assert.deepEqual(await probeSiteSession(app, await siteStorage(app), origin + '/probe-second'), { source: '127.0.0.3', prefetch: 'off' });
  }
  await clickLink(app, '/sign-in');
  await button(page, 'Open sign-in window').click();
  await expect.poll(() => app.evaluate(async ({ BrowserWindow }) => {
    const popup = BrowserWindow.getAllWindows().find(window => window.getParentWindow());
    return popup?.webContents.executeJavaScript('document.querySelector("h1")?.textContent') ?? null;
  })).toBe('Signed in through the window');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getParentWindow()).close());
  await expect(page.getByText(/Sign-in window closed/)).toBeVisible();
  if (xray) {
    const secondStore = await siteStorage(app);
    const exit = once(secondProxy.process, 'exit');
    secondProxy.process.kill();
    await exit;
    assert.equal(await probeSiteSession(app, secondStore, origin + '/must-not-fall-back'), null);
    assert.equal(routes.get('/must-not-fall-back'), undefined);
    await stopFixtureClient(app, await resolvedProxy(app));
    await expect(page.getByRole('alert').filter({ hasText: 'Xray stopped. Web access is blocked.' })).toBeVisible();
    await go(page, origin + '/must-not-load-after-xray-exit');
    assert.equal(routes.get('/must-not-load-after-xray-exit'), undefined);
    assert.equal(await account(app), null);
    assert.deepEqual(await probeSiteSession(app, firstStore, origin + '/first-still-routed'), { source: '127.0.0.2', prefetch: 'off' });
    assert.equal(await resolvedDefaultProxy(app, origin), defaultRoute);
  }
  await app.close();

  const legacyStore = path.join(profileDirectory, 'Partitions', 'forge-site-' + projectId + '-' + firstPlainId);
  if (useLongProfile) {
    assert.ok(path.join(legacyStore, 'Cookies-journal').length >= 260);
    assert.equal(path.dirname(firstStore), path.join(profileDirectory, 'Sites'));
    await mkdir(path.dirname(legacyStore), { recursive: true });
    await rename(firstStore, legacyStore);
  }

  app = await launch();
  page = await app.firstWindow();
  await chromeCommand(page, 'File', 'Projects');
  await button(page, 'Studio lighting reference').click();
  await openExisting(page, firstId);
  await expect.poll(() => account(app)).toBe('Signed in');
  assert.equal(await siteStorage(app), firstStore);
  if (useLongProfile) await assert.rejects(stat(legacyStore), { code: 'ENOENT' });
  await expect(button(page, 'Unmute Web')).toBeVisible();
  if (xray) {
    await expect(button(page, 'VLESS proxy')).toHaveAttribute('data-connected', 'true');
    await button(page, 'VLESS proxy').click();
    await button(page, 'Disconnect').click();
    await expect(button(page, 'Disconnect')).toBeDisabled();
    await expect.poll(() => resolvedProxy(app)).not.toMatch(/^SOCKS5 127\.0\.0\.1:/);
    await expect.poll(() => account(app)).toBe('Signed in');
  }
  const clear = page.getByRole('dialog', { name: 'Clear data for this Web card?' });
  await button(page, 'Clear site data').click();
  await expect(clear).toBeVisible();
  await expect(button(clear, 'Cancel')).toBeFocused();
  await expect.poll(() => account(app)).toBeNull();
  await page.keyboard.press('Escape');
  await expect(clear).toHaveCount(0);
  await expect.poll(() => account(app)).toBe('Signed in');
  await button(page, 'Clear site data').click();
  await button(clear, 'Cancel').click();
  await expect.poll(() => account(app)).toBe('Signed in');
  await button(page, 'Clear site data').click();
  await button(clear, 'Clear site data').click();
  await expect(page.getByText(/Web data cleared/)).toBeVisible();
  assert.equal(await account(app), null);
  await go(page, origin + '/');
  await expect.poll(() => account(app)).toBe('Guest');
  await button(page, 'Back').click();
  await openExisting(page, secondId);
  if (xray) {
    await expect(page.getByRole('alert').filter({ hasText: 'Web access is blocked' })).toBeVisible();
    await go(page, origin + '/must-not-load-after-restart');
    assert.equal(routes.get('/must-not-load-after-restart'), undefined);
    assert.equal(await account(app), null);
    await button(page, 'VLESS proxy').click();
    await button(page, 'Disconnect').click();
    await expect(button(page, 'Disconnect')).toBeDisabled();
    await expect.poll(() => clientAddress(app)).toBe('127.0.0.1');
  }
  await go(page, origin + '/');
  await expect.poll(() => account(app)).toBe('Signed in');
  if (xray) {
    await connectProxy(page, 'vless://unusable');
    await expect(page.getByRole('alert').filter({ hasText: 'This VLESS link needs a UUID, server and port.' })).toBeVisible();
    await expect.poll(async () => {
      const { rows } = value(await invoke(page, 'logsPage', { before: null, query: 'WEB_PROXY_NOT_APPLIED', level: 'warning' }));
      assert.ok(!JSON.stringify(rows).includes('vless://unusable'));
      return rows.some(row => row.summary === 'Connect Web VLESS proxy' && row.details?.nodeId === secondId);
    }).toBe(true);
    await go(page, origin + '/must-not-load-after-invalid-link');
    assert.equal(routes.get('/must-not-load-after-invalid-link'), undefined);
    await button(page, 'Disconnect').click();
    await expect.poll(() => account(app)).toBe('Signed in');
  }
  const offline = createServer({ key, cert });
  offline.listen(0, '127.0.0.1');
  await once(offline, 'listening');
  const offlineAddress = 'https://127.0.0.1:' + offline.address().port + '/';
  await new Promise((resolve, reject) => offline.close(error => error ? reject(error) : resolve()));
  await go(page, offlineAddress);
  await expect(page.getByRole('alert').filter({ hasText: 'Web is unreachable' })).toBeVisible();

  await button(page, 'Back').click();
  await app.evaluate((_electron, file) => { globalThis.forgeSiteDestination = file; }, archive);
  const current = await view(page);
  value(await invoke(page, 'exportBackup', { projectId, baseRevision: current.revision }));
  await app.evaluate((_electron, file) => { globalThis.forgeSiteBrowse = file; }, archive);
  const { token } = value(await invoke(page, 'inspectBackup'));
  await app.evaluate((_electron, dir) => { globalThis.forgeSiteBrowse = dir; }, run);
  const { projectId: restoredId, folder } = value(await invoke(page, 'restoreBackup', token));
  assert.notEqual(restoredId, projectId);
  const restored = value(await invoke(page, 'openRecent', restoredId));
  assert.deepEqual(JSON.parse(restored.space.nodes.find(node => node.id === firstId).content.payload), { reference: null, url: origin + '/' });
  await chromeCommand(page, 'File', 'Projects');
  await app.evaluate((_electron, dir) => { globalThis.forgeSiteBrowse = dir; }, path.join(run, folder));
  await button(page, 'Open project').click();
  assert.equal((await view(page)).space.projectId, restoredId);
  await openExisting(page, secondId);
  await go(page, origin + '/');
  await expect.poll(() => account(app)).toBe('Guest');
  const archiveBytes = await readFile(archive);
  assert.doesNotMatch(archiveBytes.toString('latin1'), /lighting_session|synthetic-do-not-store/);
  for (const proxy of proxies) assert.ok(!archiveBytes.includes(proxy.id));
  const targetId = randomUUID();
  const linkId = randomUUID();
  async function apply(change) {
    value(await invoke(page, 'apply', {
      projectId: restoredId, baseRevision: (await view(page)).revision, operationId: randomUUID(), change,
    }));
  }
  await apply({ kind: 'add', node: { id: targetId, label: 'URL reader', position: { x: 0, y: 0 }, content: { kind: 'note', text: '' } } });
  await apply({ kind: 'connect', id: linkId, source: { nodeId: firstId, portId: 'url' }, target: { nodeId: targetId, portId: 'text' } });
  const linked = value(await invoke(page, 'linkedText', { projectId: restoredId, targetId, linkId }));
  assert.equal(linked.text, origin + '/');
  await button(page, 'Back').click();
  // The direct setup writes above advance Core's revision outside the renderer.
  await chromeCommand(page, 'File', 'Revert to Saved Project…');
  await expect(page.locator('.react-flow__node[data-id="' + targetId + '"]')).toBeAttached();
  await checkQuickSite(app, page);
  if (xray && !useLongProfile) await checkSourceProxy(app, page, restoredId);
  console.log(JSON.stringify({
    outcome: 'PASS', run, profilePathLength: profileDirectory.length, migratedLongProfile: useLongProfile,
    chromeScreenshot, pageScreenshot,
    nativeViewMountedOnlyInPlain: true, leftAltWheelFromNativePage: true, quickSearchOpensSite: true,
    backForwardReload: true, forbiddenRedirect: true, offlineAndExpiredVisible: true, approvedSignInWindow: true,
    profilesPersistAndClearIndividually: true, checkedDownloadBytesAndMark: true, refusedUnknownAndOversized: true,
    canceledAndOccupiedDestinationPreserved: true, sanitizedUrlRoundTrip: true, frameworkIsolated: true, liveMutedVideo: true, vless: Boolean(xray), independentVlessRoutes: Boolean(xray), failClosed: Boolean(xray),
    coreSha256: createHash('sha256').update(await readFile(process.env.FORGE_DEV_CORE_EXECUTABLE ?? path.join(root, '.local/bin/forge-core.exe'))).digest('hex'),
  }, null, 2));
}

try {
  await runQualification();
} finally {
  if (app) await app.close();
  for (const proxy of proxies) proxy.process.kill();
  server.closeAllConnections();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
